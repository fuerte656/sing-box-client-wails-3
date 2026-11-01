// Package services holds the Go services the frontend calls (through the generated bindings in
// frontend/bindings). They stay thin: the work is done by the internal packages.
package services

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"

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
type FilesService struct{}

// DataDir is the app's data folder, with forward slashes.
func (FilesService) DataDir() (string, error) {
	dir, err := appdata.Dir()
	return filepath.ToSlash(dir), err
}

// DownloadsDir is the user's Downloads folder, with forward slashes.
func (FilesService) DownloadsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.ToSlash(filepath.Join(home, "Downloads"))
}

// NativePath converts a forward-slash path to the OS form (backslashes on Windows).
func (FilesService) NativePath(path string) string {
	return filepath.FromSlash(path)
}

func (FilesService) Exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// Stat describes a path; nil when it does not exist.
func (FilesService) Stat(path string) *FileStat {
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
func (FilesService) ReadText(path string) *string {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	text := string(data)
	return &text
}

func (FilesService) WriteText(path string, data string) error {
	return os.WriteFile(path, []byte(data), 0o644)
}

func (FilesService) AppendText(path string, data string) error {
	return appendFile(path, []byte(data))
}

// ReadBinary reads size bytes at pos (size < 0: to the end), base64-encoded.
func (FilesService) ReadBinary(path string, pos int64, size int) (string, error) {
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
func (FilesService) WriteBinary(path string, data string) error {
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o644)
}

// AppendBinary appends base64-encoded data.
func (FilesService) AppendBinary(path string, data string) error {
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	return appendFile(path, raw)
}

// EnsureDir creates a directory and its parents.
func (FilesService) EnsureDir(path string) error {
	return os.MkdirAll(path, 0o755)
}

// Remove deletes a file or a whole directory tree; a missing path is not an error.
func (FilesService) Remove(path string) error {
	return os.RemoveAll(path)
}

// Move renames, or copies and deletes across volumes.
func (s FilesService) Move(source string, destination string) error {
	if err := os.Rename(source, destination); err == nil {
		return nil
	}
	if err := s.Copy(source, destination); err != nil {
		return err
	}
	return os.Remove(source)
}

// Copy copies a file.
func (FilesService) Copy(source string, destination string) error {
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
func (FilesService) ReadDir(path string, recursive bool) ([]DirEntry, error) {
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
func (FilesService) Size(path string) int64 {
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
func (FilesService) Download(ctx context.Context, url string, target string, userAgent string) error {
	return download.ToFile(ctx, url, target, userAgent)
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
