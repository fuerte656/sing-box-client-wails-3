//go:build !windows

package procs

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// CoreAttr starts sing-box in its own process group, so signals meant for the app (Ctrl+C in a
// development terminal) do not reach it.
func CoreAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}

// HiddenAttr needs nothing outside Windows.
func HiddenAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{}
}

// DetachedAttr starts a process in its own session, so it outlives this one (the watchdog).
func DetachedAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setsid: true}
}

// Alive reports whether a process with this PID is running (a zombie counts as gone).
func Alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	if err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	if runtime.GOOS == "linux" {
		if stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat"); err == nil {
			// Fields: pid (comm) state ...; comm may contain spaces, so look after the last ')'.
			if i := strings.LastIndexByte(string(stat), ')'); i >= 0 && i+2 < len(stat) && stat[i+2] == 'Z' {
				return false
			}
		}
	}
	return true
}

// ImageName is the executable's file name, e.g. "sing-box"; empty when unknown.
func ImageName(pid int) string {
	if runtime.GOOS == "linux" {
		if exe, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/exe"); err == nil {
			return filepath.Base(strings.TrimSuffix(exe, " (deleted)"))
		}
	}
	out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "comm=").Output()
	if err != nil {
		return ""
	}
	return filepath.Base(strings.TrimSpace(string(out)))
}

// Interrupt sends SIGINT, as Ctrl+C would; sing-box then shuts down cleanly.
func Interrupt(pid int) error {
	return syscall.Kill(pid, syscall.SIGINT)
}

// Kill sends SIGKILL.
func Kill(pid int) error {
	return syscall.Kill(pid, syscall.SIGKILL)
}

// Wait polls until the process exits or timeout passes (negative: no limit); true when it exited.
func Wait(pid int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for Alive(pid) {
		if timeout >= 0 && time.Now().After(deadline) {
			return false
		}
		time.Sleep(100 * time.Millisecond)
	}
	return true
}
