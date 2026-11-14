// Package instance keeps instance/instance.json, which records this app's PID and the PID of the
// sing-box it runs, and instance/events.log, which says how each run started and ended. A later
// run and the watchdog use the lock to clean up a sing-box left behind by a crash.
package instance

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/fuerte656/sing-box-client-wails-3/internal/appdata"
	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
)

// Lock is the content of instance.json.
type Lock struct {
	PID       int    `json:"pid"`
	StartedAt int64  `json:"startedAt"`
	CorePID   int    `json:"corePid,omitempty"`
	Image     string `json:"image,omitempty"`
}

var mu sync.Mutex

// Dir is <data>/instance, created on demand.
func Dir() (string, error) {
	dir, err := appdata.Path("instance")
	if err != nil {
		return "", err
	}
	return dir, os.MkdirAll(dir, 0o755)
}

// LockPath is <data>/instance/instance.json.
func LockPath() (string, error) {
	dir, err := Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "instance.json"), nil
}

// Read returns the lock at path, or nil when there is none (or it is unreadable).
func Read(path string) *Lock {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var lock Lock
	if json.Unmarshal(data, &lock) != nil {
		return nil
	}
	return &lock
}

// Claim writes a fresh lock for this process and returns the previous one, if any.
func Claim() (*Lock, error) {
	mu.Lock()
	defer mu.Unlock()
	path, err := LockPath()
	if err != nil {
		return nil, err
	}
	previous := Read(path)
	exe, _ := os.Executable()
	err = write(path, &Lock{PID: os.Getpid(), StartedAt: time.Now().UnixMilli(), Image: filepath.Base(exe)})
	return previous, err
}

// SetCorePID records the running sing-box's PID (0 when stopped), unless another copy owns the lock.
func SetCorePID(pid int) {
	mu.Lock()
	defer mu.Unlock()
	path, err := LockPath()
	if err != nil {
		return
	}
	lock := Read(path)
	if lock == nil || lock.PID != os.Getpid() {
		return
	}
	lock.CorePID = pid
	_ = write(path, lock)
}

// Release removes the lock on a normal exit, unless another copy owns it.
func Release() {
	mu.Lock()
	defer mu.Unlock()
	path, err := LockPath()
	if err != nil {
		return
	}
	if lock := Read(path); lock != nil && lock.PID == os.Getpid() {
		_ = os.Remove(path)
	}
}

// LogEvent appends a line to instance/events.log as "<local time> [<who> <pid>] <message>".
func LogEvent(who string, message string) {
	dir, err := Dir()
	if err != nil {
		return
	}
	line := fmt.Sprintf("%s [%s %d] %s\n", time.Now().Format("2006-01-02T15:04:05"), who, os.Getpid(), message)
	f, err := os.OpenFile(filepath.Join(dir, "events.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.WriteString(line)
}

func write(path string, lock *Lock) error {
	data, err := json.MarshalIndent(lock, "", "  ")
	if err != nil {
		return err
	}
	// Write and rename, so a reader never sees half a file.
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// RunningCopy is the PID of another copy of the app that holds the lock and is still running,
// or 0. Wails' own single-instance lock lives in a per-user temporary folder, so it misses a
// copy running as root (relaunched for TUN); this lock is in the data folder both share.
func RunningCopy() int {
	path, err := LockPath()
	if err != nil {
		return 0
	}
	lock := Read(path)
	if lock == nil || lock.PID == os.Getpid() || !procs.Alive(lock.PID) {
		return 0
	}
	// A reused PID belongs to some other program.
	if lock.Image != "" && procs.ImageName(lock.PID) != lock.Image {
		return 0
	}
	return lock.PID
}
