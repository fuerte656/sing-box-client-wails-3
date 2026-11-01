package core

import (
	"runtime"
	"strings"
	"time"

	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
)

// BinaryName is sing-box's executable name on this OS.
func BinaryName() string {
	if runtime.GOOS == "windows" {
		return "sing-box.exe"
	}
	return "sing-box"
}

// StopOrphan stops a sing-box that no longer has its app (it crashed, was killed, or this is the
// watchdog): an interrupt first, so it restores the system proxy, then a kill after timeout.
// PIDs of other programs are left alone, as the PID may have been reused.
func StopOrphan(pid int, timeout time.Duration) (stopped bool, graceful bool) {
	if pid <= 0 || !procs.Alive(pid) || !strings.EqualFold(procs.ImageName(pid), BinaryName()) {
		return false, false
	}
	if procs.Interrupt(pid) == nil && procs.Wait(pid, timeout) {
		return true, true
	}
	_ = procs.Kill(pid)
	procs.Wait(pid, 5*time.Second)
	return true, false
}
