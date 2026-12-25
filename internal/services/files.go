// Package services holds the Go services the frontend calls (through the generated bindings in
// frontend/bindings). They stay thin: the work is done by the internal packages.
package services

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/fuerte656/sing-box-client-wails-3/internal/appdata"
	"github.com/fuerte656/sing-box-client-wails-3/internal/download"
)

// FileStat is what Stat reports about a path.
type FileStat struct {
	Size        int64 `json:"size"`
	IsFile      bool  `json:"isFile"`
	IsDirectory bool  `json:"isDirectory"`
	// ModifiedAt is in milliseconds since the epoch.
	ModifiedAt int64 `json:"modifiedAt"`
}

// DirEntry is one entry of ReadDir.
type DirEntry struct {
	// Path uses forward slashes, like every path the frontend handles.
	Path        string `json:"path"`
	Name        string `json:"name"`
	IsDirectory bool   `json:"isDirectory"`
}

// FilesService is the frontend's file access. Paths may use forward slashes on every OS.
//
// The app only needs its data folder, the Downloads folder (Taildrop's default target) and the
// files the user picked through a file dialog. Paths outside the first two are refused unless
// the frontend registered them with Approve after the user chose them, so a script that ran in
// the webview cannot read or write the rest of the filesystem through this service.
type FilesService struct {
	mu       sync.Mutex
	approved map[string]bool // cleaned absolute paths (OS form) of user-chosen locations
}

func NewFilesService() *FilesService {
	return &FilesService{approved: map[string]bool{}}
}

// Approve allows the app to read and write path and everything below it for this run. The
// frontend calls it with the paths a file dialog returned (or a folder setting the user picked).
func (s *FilesService) Approve(path string) error {
	root, err := canonicalPath(path)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.approved[root] = true
	return nil
}

// DataDir is the app's data folder, with forward slashes.
func (*FilesService) DataDir() (string, error) {
	dir, err := appdata.Dir()
	return filepath.ToSlash(dir), err
}

// DownloadsDir is the user's Downloads folder, with forward slashes.
func (*FilesService) DownloadsDir() string {
	dir, err := downloadsDir()
	if err != nil {
		return ""
	}
	return filepath.ToSlash(dir)
}

// NativePath converts a forward-slash path to the OS form (backslashes on Windows).
func (*FilesService) NativePath(path string) string {
	return filepath.FromSlash(path)
}

func (s *FilesService) Exists(path string) bool {
	if !s.allowed(path) {
		return false
	}
	_, err := os.Stat(path)
	return err == nil
}

// Stat describes a path; nil when it does not exist or lies outside the allowed folders.
func (s *FilesService) Stat(path string) *FileStat {
	if !s.allowed(path) {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil
	}
	return &FileStat{
		Size:        info.Size(),
		IsFile:      info.Mode().IsRegular(),
		IsDirectory: info.IsDir(),
		ModifiedAt:  info.ModTime().UnixMilli(),
	}
}

// ReadText returns a file's content; nil when it cannot be read.
func (s *FilesService) ReadText(path string) *string {
	if !s.allowed(path) {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	text := string(data)
	return &text
}

func (s *FilesService) WriteText(path string, data string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(data), 0o644)
}

func (s *FilesService) AppendText(path string, data string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	return appendFile(path, []byte(data))
}

// ReadBinary reads size bytes at pos (size < 0: to the end), base64-encoded.
func (s *FilesService) ReadBinary(path string, pos int64, size int) (string, error) {
	if err := s.guard(path); err != nil {
		return "", err
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err := f.Seek(pos, io.SeekStart); err != nil {
		return "", err
	}
	var data []byte
	if size < 0 {
		data, err = io.ReadAll(f)
	} else {
		data = make([]byte, size)
		var n int
		n, err = io.ReadFull(f, data)
		data = data[:n]
		if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
			err = nil
		}
	}
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

// WriteBinary writes base64-encoded data, replacing the file.
func (s *FilesService) WriteBinary(path string, data string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o644)
}

// AppendBinary appends base64-encoded data.
func (s *FilesService) AppendBinary(path string, data string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	return appendFile(path, raw)
}

// EnsureDir creates a directory and its parents.
func (s *FilesService) EnsureDir(path string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	return os.MkdirAll(path, 0o755)
}

// Remove deletes a file or a whole directory tree; a missing path is not an error.
func (s *FilesService) Remove(path string) error {
	if err := s.guard(path); err != nil {
		return err
	}
	return os.RemoveAll(path)
}

// Move renames, or copies and deletes across volumes.
func (s *FilesService) Move(source string, destination string) error {
	if err := s.guard(source); err != nil {
		return err
	}
	if err := s.guard(destination); err != nil {
		return err
	}
	if err := os.Rename(source, destination); err == nil {
		return nil
	}
	if err := s.copy(source, destination); err != nil {
		return err
	}
	return os.Remove(source)
}

// Copy copies a file.
func (s *FilesService) Copy(source string, destination string) error {
	if err := s.guard(source); err != nil {
		return err
	}
	if err := s.guard(destination); err != nil {
		return err
	}
	return s.copy(source, destination)
}

func (s *FilesService) copy(source string, destination string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(destination)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// ReadDir lists a directory, or its whole tree when recursive.
func (s *FilesService) ReadDir(path string, recursive bool) ([]DirEntry, error) {
	if err := s.guard(path); err != nil {
		return nil, err
	}
	entries := []DirEntry{}
	if !recursive {
		list, err := os.ReadDir(path)
		if err != nil {
			return nil, err
		}
		for _, e := range list {
			entries = append(entries, DirEntry{
				Path:        filepath.ToSlash(filepath.Join(path, e.Name())),
				Name:        e.Name(),
				IsDirectory: e.IsDir(),
			})
		}
		return entries, nil
	}
	err := filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
		if err != nil || p == path {
			return err
		}
		entries = append(entries, DirEntry{Path: filepath.ToSlash(p), Name: d.Name(), IsDirectory: d.IsDir()})
		return nil
	})
	return entries, err
}

// Size is the total size in bytes of a file or directory tree (0 when missing).
func (s *FilesService) Size(path string) int64 {
	if !s.allowed(path) {
		return 0
	}
	var total int64
	_ = filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if info, err := d.Info(); err == nil && info.Mode().IsRegular() {
			total += info.Size()
		}
		return nil
	})
	return total
}

// Download fetches url into target (remote profiles).
func (s *FilesService) Download(ctx context.Context, url string, target string, userAgent string) error {
	if err := s.guard(target); err != nil {
		return err
	}
	return download.ToFile(ctx, url, target, userAgent)
}

// guard refuses a path outside the allowed folders.
func (s *FilesService) guard(path string) error {
	if s.allowed(path) {
		return nil
	}
	return fmt.Errorf("%s is outside the folders this app may use (its data folder, Downloads, and locations the user picked in a file dialog)", filepath.FromSlash(path))
}

// allowed reports whether path is the data folder, the Downloads folder, or below one of them
// or an approved location.
func (s *FilesService) allowed(path string) bool {
	target, err := canonicalPath(path)
	if err != nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if dir, err := appdata.Dir(); err == nil && s.inside(target, dir) {
		return true
	}
	if downloads, err := downloadsDir(); err == nil && s.inside(target, downloads) {
		return true
	}
	for root := range s.approved {
		if s.inside(target, root) {
			return true
		}
	}
	return false
}

// inside reports whether path is root or below it. Windows paths compare case-insensitively,
// the way the OS itself does.
func (s *FilesService) inside(path string, root string) bool {
	if runtime.GOOS == "windows" {
		path, root = strings.ToLower(path), strings.ToLower(root)
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

// canonicalPath turns a (possibly forward-slashed) path into an absolute cleaned OS path.
func canonicalPath(path string) (string, error) {
	abs, err := filepath.Abs(filepath.FromSlash(path))
	if err != nil {
		return "", err
	}
	return filepath.Clean(abs), nil
}

// downloadsDir is the user's Downloads folder in OS form.
func downloadsDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Downloads"), nil
}

func appendFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
