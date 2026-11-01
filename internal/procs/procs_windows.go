// Package procs has the process operations the backend needs on every OS: whether a PID is
// alive, its executable, a graceful interrupt (what Ctrl+C would do), a forced kill, and the
// process attributes used to start sing-box, helpers and the watchdog.
package procs

import (
	"errors"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const stillActive = 259

var (
	kernel32                  = windows.NewLazySystemDLL("kernel32.dll")
	procAttachConsole         = kernel32.NewProc("AttachConsole")
	procFreeConsole           = kernel32.NewProc("FreeConsole")
	procSetConsoleCtrlHandler = kernel32.NewProc("SetConsoleCtrlHandler")
	procGetConsoleWindow      = kernel32.NewProc("GetConsoleWindow")

	// Only one console can be attached per process, so interrupts take turns.
	consoleMu sync.Mutex
	// Returns TRUE for every console event: while attached to sing-box's console, the event
	// sent to it must not end this process (the default handler would call ExitProcess).
	ignoreCtrl = windows.NewCallback(func(uint32) uintptr { return 1 })
)

const attachParentProcess = ^uintptr(0) // ATTACH_PARENT_PROCESS (DWORD -1)

// CoreAttr starts sing-box in its own process group (so a console event reaches it alone)
// with a console that has no window.
func CoreAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_NO_WINDOW,
		HideWindow:    true,
	}
}

// HiddenAttr runs a console program (sing-box version/check, explorer) without a window.
func HiddenAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW, HideWindow: true}
}

// DetachedAttr starts a process that outlives this one (the watchdog), without a console.
func DetachedAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		CreationFlags: windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP,
		HideWindow:    true,
	}
}

// Alive reports whether a process with this PID is running.
func Alive(pid int) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		// Access denied still means it exists (e.g. an elevated process seen from a normal one).
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(h)
	var code uint32
	if windows.GetExitCodeProcess(h, &code) != nil {
		return false
	}
	return code == stillActive
}

// ImageName is the executable's file name, e.g. "sing-box.exe"; empty when unknown.
func ImageName(pid int) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_PATH)
	size := uint32(len(buf))
	if windows.QueryFullProcessImageName(h, 0, &buf[0], &size) != nil {
		return ""
	}
	return filepath.Base(windows.UTF16ToString(buf[:size]))
}

// Interrupt sends CTRL_BREAK to the process group led by pid (sing-box is started as one, see
// CoreAttr). Go maps it to os.Interrupt, so sing-box shuts down cleanly and restores the system
// proxy. It attaches to the target's console for that, as only processes sharing a console can
// send it events.
func Interrupt(pid int) error {
	consoleMu.Lock()
	defer consoleMu.Unlock()

	hadConsole, _, _ := procGetConsoleWindow.Call()
	_, _, _ = procFreeConsole.Call()
	if r, _, err := procAttachConsole.Call(uintptr(pid)); r == 0 {
		reattach(hadConsole != 0)
		return err
	}
	_, _, _ = procSetConsoleCtrlHandler.Call(ignoreCtrl, 1)
	sendErr := windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, uint32(pid))
	// The event is delivered asynchronously, to this process too: stay attached and keep
	// ignoring it until it has been handled.
	time.Sleep(200 * time.Millisecond)
	_, _, _ = procFreeConsole.Call()
	_, _, _ = procSetConsoleCtrlHandler.Call(ignoreCtrl, 0)
	reattach(hadConsole != 0)
	return sendErr
}

// reattach gives a development build (started from a terminal) its console back.
func reattach(hadConsole bool) {
	if hadConsole {
		_, _, _ = procAttachConsole.Call(attachParentProcess)
	}
}

// Kill terminates the process.
func Kill(pid int) error {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	return windows.TerminateProcess(h, 1)
}

// Wait blocks until the process exits or timeout passes; true when it exited.
func Wait(pid int, timeout time.Duration) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return !Alive(pid)
	}
	defer windows.CloseHandle(h)
	ms := uint32(windows.INFINITE)
	if timeout >= 0 {
		ms = uint32(timeout.Milliseconds())
	}
	event, _ := windows.WaitForSingleObject(h, ms)
	return event == windows.WAIT_OBJECT_0
}
