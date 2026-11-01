// Package desktop is what differs between operating systems outside of process management:
// file manager, browser and terminal, TUN privileges, and the webview engine's version.
package desktop

import "runtime"

// TunPrivilegeResult is the outcome of AcquireTunPrivileges.
type TunPrivilegeResult string

const (
	// TunGranted means sing-box can open a TUN interface now; start it again.
	TunGranted TunPrivilegeResult = "granted"
	// TunRelaunch means an elevated copy of the app is starting; this one should quit.
	TunRelaunch TunPrivilegeResult = "relaunch"
)

// ReplaceFlag is passed to an elevated copy: it waits for the copy that started it to quit
// before taking over (that copy still holds the single-instance lock).
const ReplaceFlag = "--replace"

// Info describes the platform to the frontend.
type Info struct {
	// OS is windows, linux or darwin.
	OS string `json:"os"`
	// Arch is Go's GOARCH (amd64, arm64, ...).
	Arch string `json:"arch"`
	// TunPrivilegeAction labels the button that calls AcquireTunPrivileges.
	TunPrivilegeAction string `json:"tunPrivilegeAction"`
	// TunPrivilegeHint explains why a TUN profile cannot start yet and what the action does.
	TunPrivilegeHint string `json:"tunPrivilegeHint"`
}

// PlatformInfo describes this OS and CPU.
func PlatformInfo() Info {
	info := platformInfo()
	info.OS = runtime.GOOS
	info.Arch = runtime.GOARCH
	return info
}
