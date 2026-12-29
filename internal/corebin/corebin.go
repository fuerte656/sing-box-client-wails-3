// Package corebin manages the sing-box binary in <data>/core: its version, `sing-box check`,
// and installing a release (download, extract, replace).
package corebin

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/fuerte656/sing-box-client-wails-3/internal/appdata"
	"github.com/fuerte656/sing-box-client-wails-3/internal/core"
	"github.com/fuerte656/sing-box-client-wails-3/internal/download"
	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
)

var versionPattern = regexp.MustCompile(`sing-box version (\S+)`)

// backupSuffix marks the copy of the previous binary that an install keeps for RestorePrevious.
const backupSuffix = ".old"

// Dir is <data>/core, created on demand.
func Dir() (string, error) {
	dir, err := appdata.Path("core")
	if err != nil {
		return "", err
	}
	return dir, os.MkdirAll(dir, 0o755)
}

// Binary is the full path of the sing-box executable (it may not exist yet).
func Binary() (string, error) {
	dir, err := Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, core.BinaryName()), nil
}

// Version of the installed binary, e.g. "1.14.4"; empty when it is missing or does not run.
// The result is cached per binary and its mtime/size: the frontend refreshes it on every start,
// and running the binary for the string each time is needless work.
func Version() string {
	binary, err := Binary()
	if err != nil {
		return ""
	}
	info, err := os.Stat(binary)
	if err != nil {
		return ""
	}
	versionMu.Lock()
	if versionCache.path == binary && versionCache.modTime.Equal(info.ModTime()) && versionCache.size == info.Size() {
		cached := versionCache.version
		versionMu.Unlock()
		return cached
	}
	versionMu.Unlock()
	out, _ := run(10*time.Second, binary, "version")
	version := ""
	if m := versionPattern.FindStringSubmatch(out); m != nil {
		version = m[1]
	}
	versionMu.Lock()
	versionCache = cachedVersion{path: binary, modTime: info.ModTime(), size: info.Size(), version: version}
	versionMu.Unlock()
	return version
}

var (
	versionMu    sync.Mutex
	versionCache cachedVersion
)

// cachedVersion is the last Version() result and what it was measured from.
type cachedVersion struct {
	path    string
	modTime time.Time
	size    int64
	version string
}

// Check runs `sing-box check` on a configuration: empty when it is valid, else the error output.
func Check(content string) (string, error) {
	binary, err := Binary()
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(binary); err != nil {
		return "", errors.New("sing-box is not installed")
	}
	dir, err := appdata.Path("work")
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// A fresh name per check, so two checks do not overwrite each other's configuration.
	file, err := os.CreateTemp(dir, "check-*.json")
	if err != nil {
		return "", err
	}
	name := file.Name()
	file.Close()
	defer os.Remove(name)
	if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
		return "", err
	}
	out, err := run(30*time.Second, binary, "check", "-c", name, "-D", dir, "--disable-color")
	if err == nil {
		return "", nil
	}
	if msg := strings.TrimSpace(out); msg != "" {
		return msg, nil
	}
	return err.Error(), nil
}

// Schema runs `sing-box schema` and returns the JSON Schema of the installed binary (sing-box
// 1.14+, where the command was added); the error message explains when it is unavailable.
func Schema() (string, error) {
	binary, err := Binary()
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(binary); err != nil {
		return "", errors.New("sing-box is not installed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "schema")
	cmd.SysProcAttr = procs.HiddenAttr()
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// TailcatKeypair is the output of `sing-box generate tailcat-keypair` (sing-box 1.15+).
type TailcatKeypair struct {
	PrivateKey   string `json:"privateKey"`
	PublicKey    string `json:"publicKey"`
	DiscoKey     string `json:"discoKey"`
	PreSharedKey string `json:"preSharedKey"`
	// Address is the peer's unique local address (fd7a:… like Tailscale's).
	Address string `json:"address"`
}

var tailcatFieldPattern = regexp.MustCompile(`(?m)^([A-Za-z]+):\s*(\S+)\s*$`)

// GenerateTailcatKeypair runs `sing-box generate tailcat-keypair` and parses its output.
func GenerateTailcatKeypair() (*TailcatKeypair, error) {
	binary, err := Binary()
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(binary); err != nil {
		return nil, errors.New("sing-box is not installed")
	}
	out, err := run(15*time.Second, binary, "generate", "tailcat-keypair")
	if err != nil {
		//sing-box < 1.15 does not know the command; its output says so.
		if msg := strings.TrimSpace(out); msg != "" {
			return nil, errors.New(msg)
		}
		return nil, err
	}
	keypair := &TailcatKeypair{}
	fields := map[string]*string{
		"PrivateKey":   &keypair.PrivateKey,
		"PublicKey":    &keypair.PublicKey,
		"DiscoKey":     &keypair.DiscoKey,
		"PreSharedKey": &keypair.PreSharedKey,
		"Address":      &keypair.Address,
	}
	for _, match := range tailcatFieldPattern.FindAllStringSubmatch(out, -1) {
		if field, ok := fields[match[1]]; ok {
			*field = match[2]
		}
	}
	if keypair.PrivateKey == "" {
		return nil, fmt.Errorf("unexpected output from tailcat-keypair: %s", strings.TrimSpace(out))
	}
	return keypair, nil
}

// ReleaseAssetName is the GitHub release asset for this OS and CPU,
// e.g. sing-box-1.14.4-windows-amd64.zip.
func ReleaseAssetName(version string) string {
	arch := runtime.GOARCH
	if arch == "arm" {
		arch = "armv7"
	}
	switch runtime.GOOS {
	case "windows":
		return fmt.Sprintf("sing-box-%s-windows-%s.zip", version, arch)
	default:
		return fmt.Sprintf("sing-box-%s-%s-%s.tar.gz", version, runtime.GOOS, arch)
	}
}

// Stage is reported while installing: downloading, extracting, installing.
type Stage func(stage string)

// Install downloads a release archive and replaces the files in <data>/core with its contents.
// sing-box must not be running, as Windows keeps a running binary locked. expectedSHA256 (bare
// hex or "sha256:...", as GitHub's releases API reports it) is verified against the download
// before anything is touched; an empty value skips the check. The current binary is renamed to
// <name>.old first, so RestorePrevious can undo a failed update. The archive is downloaded to
// disk and unpacked into a staging folder, so nothing large is held in memory and a failure
// before "installing" leaves the current install untouched.
func Install(ctx context.Context, url string, userAgent string, expectedSHA256 string, stage Stage) error {
	coreDir, err := Dir()
	if err != nil {
		return err
	}
	archive, err := os.CreateTemp(coreDir, "sing-box-archive-*")
	if err != nil {
		return err
	}
	archivePath := archive.Name()
	archive.Close()
	defer os.Remove(archivePath)
	stage("downloading")
	if _, err := download.ToFileChecked(ctx, url, userAgent, archivePath, expectedSHA256); err != nil {
		return err
	}
	stage("extracting")
	staging, err := os.MkdirTemp(coreDir, "staging-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	if err := extractTo(archivePath, strings.HasSuffix(strings.ToLower(url), ".zip"), staging); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(staging, core.BinaryName())); err != nil {
		return fmt.Errorf("archive does not contain %s", core.BinaryName())
	}
	stage("installing")
	// Back the current binary up before touching the folder: a failed install (or one whose
	// config check fails afterwards) rolls back to it.
	if err := backup(); err != nil {
		return err
	}
	entries, err := os.ReadDir(staging)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		target := filepath.Join(coreDir, entry.Name())
		// Move next to the target and rename over it, so a failed rename leaves the old file.
		tmp := target + ".new"
		if err := os.Rename(filepath.Join(staging, entry.Name()), tmp); err != nil {
			return err
		}
		if err := os.Rename(tmp, target); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}
	return nil
}

// backup renames the installed binary to <name>.old, replacing an older backup. It does nothing
// when no binary is installed yet.
func backup() error {
	binary, err := Binary()
	if err != nil {
		return err
	}
	if _, err := os.Stat(binary); err != nil {
		return nil
	}
	_ = os.Remove(binary + backupSuffix)
	return os.Rename(binary, binary+backupSuffix)
}

// RestorePrevious puts the binary saved by the last install back and reports whether one existed.
func RestorePrevious() (bool, error) {
	binary, err := Binary()
	if err != nil {
		return false, err
	}
	backup := binary + backupSuffix
	if _, err := os.Stat(backup); err != nil {
		return false, nil
	}
	if err := os.Rename(backup, binary); err != nil {
		return false, err
	}
	return true, nil
}

// extractTo unpacks an archive into dir, keeping its regular files by base name (releases keep
// them in one folder). Entries are streamed to disk one at a time, not buffered in memory.
func extractTo(archivePath string, isZip bool, dir string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()
	if isZip {
		info, err := f.Stat()
		if err != nil {
			return err
		}
		zr, err := zip.NewReader(f, info.Size())
		if err != nil {
			return err
		}
		for _, entry := range zr.File {
			if entry.FileInfo().IsDir() {
				continue
			}
			rc, err := entry.Open()
			if err != nil {
				return err
			}
			err = writeEntry(rc, filepath.Join(dir, filepath.Base(entry.Name)))
			rc.Close()
			if err != nil {
				return err
			}
		}
		return nil
	}
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		header, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if header.Typeflag != tar.TypeReg {
			continue
		}
		if err := writeEntry(tr, filepath.Join(dir, filepath.Base(header.Name))); err != nil {
			return err
		}
	}
}

// writeEntry copies one archive entry to path as an executable file.
func writeEntry(src io.Reader, path string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, src); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// run executes a command without a window and returns its combined output.
func run(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.SysProcAttr = procs.HiddenAttr()
	out, err := cmd.CombinedOutput()
	return string(out), err
}
