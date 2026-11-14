// Package watchdog is a second, windowless copy of the app that outlives it: once the app is gone
// without having stopped sing-box (a crash, a kill from Task Manager), it stops that sing-box
// cleanly, so the system proxy and TUN routes are restored (and the system DNS, see systemdns).
//
// The app starts it with: <exe> --watchdog <app pid>. sing-box's PID comes from the instance lock,
// which the app keeps current.
package watchdog

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"time"

	"github.com/fuerte656/sing-box-client-wails-3/internal/core"
	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
	"github.com/fuerte656/sing-box-client-wails-3/internal/systemdns"
)

// Flag on the command line that selects watchdog mode.
const Flag = "--watchdog"

// Spawn starts the watchdog for the current process.
func Spawn() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, Flag, strconv.Itoa(os.Getpid()))
	cmd.SysProcAttr = procs.DetachedAttr()
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// Run is watchdog mode's main: it returns once the app is gone and cleaned up after.
func Run(args []string) {
	if len(args) < 1 {
		return
	}
	appPID, err := strconv.Atoi(args[0])
	if err != nil || !procs.Alive(appPID) {
		return
	}
	lockPath, err := instance.LockPath()
	if err != nil {
		return
	}
	instance.LogEvent("watchdog", fmt.Sprintf("watching app %d", appPID))

	procs.Wait(appPID, -1)
	// After a clean quit the app has stopped sing-box and removed the lock; after a crash the
	// lock is still there, with the sing-box it was running.
	lock := instance.Read(lockPath)
	if lock == nil || lock.PID != appPID {
		// Quit normally, or another copy has taken over (and cleans up itself).
		instance.LogEvent("watchdog", fmt.Sprintf("app %d exited", appPID))
		return
	}
	corePID := lock.CorePID
	instance.LogEvent("watchdog", fmt.Sprintf("app %d exited without releasing the lock", appPID))
	if stopped, graceful := core.StopOrphan(corePID, 5*time.Second); stopped {
		instance.LogEvent("watchdog", fmt.Sprintf("stopped leftover sing-box %d (graceful: %t)", corePID, graceful))
	}
	systemdns.Restore("watchdog")
}
