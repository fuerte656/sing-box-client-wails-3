package desktop

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

func platformInfo() Info {
	return Info{
		TunPrivilegeAction: "Restart as administrator",
		TunPrivilegeHint:   "This profile uses a TUN inbound, which requires running the client as administrator.",
	}
}

// RevealFile opens Explorer with the file selected.
func RevealFile(path string) error {
	// explorer.exe exits with 1 even on success, so its result is not checked.
	return explorer(`/select,"` + path + `"`)
}

// OpenFolder opens a folder in Explorer.
func OpenFolder(path string) error {
	return explorer(`"` + path + `"`)
}

// OpenURL opens an http(s) URL in the default browser. ShellExecute does nothing useful when the
// app runs elevated; explorer.exe hands the URL to the user's own (non-elevated) shell instead.
func OpenURL(url string) error {
	return explorer(`"` + url + `"`)
}

// OpenTerminal runs an interactive command (e.g. SSH) in a new console window.
func OpenTerminal(command string, title string) error {
	cmd := exec.Command("cmd.exe")
	// `start` opens a new console; the extra quotes keep cmd /k from stripping the command's own.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine:       fmt.Sprintf(`cmd.exe /c start "%s" cmd /k "%s"`, strings.ReplaceAll(title, `"`, ""), command),
		CreationFlags: windows.CREATE_NO_WINDOW,
		HideWindow:    true,
	}
	return cmd.Run()
}

// IsElevated reports whether the app runs as administrator.
func IsElevated() bool {
	return windows.GetCurrentProcessToken().IsElevated()
}

// HasTunPrivileges: on Windows a TUN inbound needs the whole app (and so sing-box) elevated.
func HasTunPrivileges(string) bool {
	return IsElevated()
}

// AcquireTunPrivileges starts an elevated copy through the UAC prompt; that copy waits for this
// one to quit, then takes over (see ReplaceFlag).
func AcquireTunPrivileges(string) (TunPrivilegeResult, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	args := ReplaceFlag + " " + strconv.Itoa(os.Getpid())
	verb, _ := windows.UTF16PtrFromString("runas")
	file, _ := windows.UTF16PtrFromString(exe)
	params, _ := windows.UTF16PtrFromString(args)
	// ShellExecute returns once the elevated process has started, or with ERROR_CANCELLED.
	if err := windows.ShellExecute(0, verb, file, params, nil, windows.SW_SHOWNORMAL); err != nil {
		if err == windows.ERROR_CANCELLED {
			return "", fmt.Errorf("elevation was cancelled")
		}
		return "", err
	}
	return TunRelaunch, nil
}

// WebviewEngine: WebView2 reports its full version itself (client hints), so nothing is added.
func WebviewEngine() string {
	return ""
}

func explorer(arguments string) error {
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: "explorer.exe " + arguments}
	_ = cmd.Run()
	return nil
}
