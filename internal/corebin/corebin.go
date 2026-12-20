// Package corebin manages the sing-box binary in <data>/core: its version, `sing-box check`,
// and installing a release (download, extract, replace).
package corebin

import (
	"archive/tar"
	"archive/zip"
	"bytes"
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
func Version() string {
	binary, err := Binary()
	if err != nil {
		return ""
	}
	if _, err := os.Stat(binary); err != nil {
		return ""
	}
	out, _ := run(10*time.Second, binary, "version")
	if m := versionPattern.FindStringSubmatch(out); m != nil {
		return m[1]
	}
	return ""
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
	file := filepath.Join(dir, "check.json")
	if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
		return "", err
	}
	defer os.Remove(file)
	out, err := run(30*time.Second, binary, "check", "-c", file, "-D", dir, "--disable-color")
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
// sing-box must not be running, as Windows keeps a running binary locked. The current binary is
// renamed to <name>.old first, so RestorePrevious can undo a failed update.
func Install(ctx context.Context, url string, userAgent string, stage Stage) error {
	coreDir, err := Dir()
	if err != nil {
		return err
	}
	stage("downloading")
	archive, err := download.Bytes(ctx, url, userAgent)
	if err != nil {
		return err
	}
	stage("extracting")
	files, err := extract(archive, strings.HasSuffix(strings.ToLower(url), ".zip"))
	if err != nil {
		return err
	}
	if _, ok := files[core.BinaryName()]; !ok {
		return fmt.Errorf("archive does not contain %s", core.BinaryName())
	}
	stage("installing")
	// Back the current binary up before touching the folder: a failed install (or one whose
	// config check fails afterwards) rolls back to it.
	if err := backup(); err != nil {
		return err
	}
	for name, data := range files {
		target := filepath.Join(coreDir, name)
		// Write next to the target and rename over it, so a failed write leaves the old file.
		tmp := target + ".new"
		if err := os.WriteFile(tmp, data, 0o755); err != nil {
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

// extract returns the regular files of the archive by base name (releases keep them in one folder).
func extract(archive []byte, isZip bool) (map[string][]byte, error) {
	files := map[string][]byte{}
	if isZip {
		zr, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
		if err != nil {
			return nil, err
		}
		for _, f := range zr.File {
			if f.FileInfo().IsDir() {
				continue
			}
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			data, err := io.ReadAll(rc)
			rc.Close()
			if err != nil {
				return nil, err
			}
			files[filepath.Base(f.Name)] = data
		}
		return files, nil
	}
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return nil, err
	}
	tr := tar.NewReader(gz)
	for {
		header, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return files, nil
		}
		if err != nil {
			return nil, err
		}
		if header.Typeflag != tar.TypeReg {
			continue
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			return nil, err
		}
		files[filepath.Base(header.Name)] = data
	}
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
