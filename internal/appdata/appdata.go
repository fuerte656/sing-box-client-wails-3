// Package appdata locates the app's data folder and the files the backend keeps in it.
package appdata

import (
	"os"
	"path/filepath"
	"runtime"
	"sync"
)

// DirName is the data folder's name inside the OS data directory. It differs from the
// Neutralino client's ("sing-box-client") so both can run side by side without sharing
// an instance lock or a sing-box working directory.
const DirName = "sing-box-client-wails"

var (
	dirOnce sync.Once
	dir     string
	dirErr  error
)

// Dir is <OS data dir>/sing-box-client-wails, created on first use:
// %APPDATA% on Windows, ~/Library/Application Support on macOS, $XDG_DATA_HOME
// (~/.local/share) on Linux.
func Dir() (string, error) {
	dirOnce.Do(func() {
		base, err := baseDir()
		if err != nil {
			dirErr = err
			return
		}
		dir = filepath.Join(base, DirName)
		dirErr = os.MkdirAll(dir, 0o755)
	})
	return dir, dirErr
}

// Path joins parts under the data folder.
func Path(parts ...string) (string, error) {
	d, err := Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(append([]string{d}, parts...)...), nil
}

func baseDir() (string, error) {
	switch runtime.GOOS {
	case "windows", "darwin":
		// %APPDATA% and ~/Library/Application Support.
		return os.UserConfigDir()
	default:
		if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
			return xdg, nil
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, ".local", "share"), nil
	}
}
