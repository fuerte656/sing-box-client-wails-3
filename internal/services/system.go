package services

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/fuerte656/sing-box-client-wails-3/internal/core"
	"github.com/fuerte656/sing-box-client-wails-3/internal/corebin"
	"github.com/fuerte656/sing-box-client-wails-3/internal/desktop"
	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
)

// AppVersion is the client's version, shown in Settings → About and sent as the User-Agent.
const AppVersion = "0.1.0"

// HostInfo describes the running app to the frontend.
type HostInfo struct {
	desktop.Info
	PID          int    `json:"pid"`
	AppVersion   string `json:"appVersion"`
	WailsVersion string `json:"wailsVersion"`
	// BinaryName is sing-box's executable name on this OS.
	BinaryName string `json:"binaryName"`
}

// SystemService is the OS integration the frontend needs: opening things, TUN privileges,
// notifications, the events log and quitting.
type SystemService struct {
	notifier *notifications.NotificationService
}

func NewSystemService(notifier *notifications.NotificationService) *SystemService {
	return &SystemService{notifier: notifier}
}

func (SystemService) Info() HostInfo {
	return HostInfo{
		Info:         desktop.PlatformInfo(),
		PID:          os.Getpid(),
		AppVersion:   AppVersion,
		WailsVersion: wailsVersion(),
		BinaryName:   core.BinaryName(),
	}
}

func (SystemService) OpenFolder(path string) error {
	return desktop.OpenFolder(filepath.FromSlash(path))
}

// RevealFile opens the file manager with the file selected, where the OS supports it.
func (SystemService) RevealFile(path string) error {
	return desktop.RevealFile(filepath.FromSlash(path))
}

// OpenURL opens an http(s) URL in the default browser.
func (SystemService) OpenURL(url string) error {
	return desktop.OpenURL(url)
}

// OpenTerminal runs an interactive command (e.g. SSH) in a new terminal window.
func (SystemService) OpenTerminal(command string, title string) error {
	return desktop.OpenTerminal(command, title)
}

// HasTunPrivileges reports whether sing-box can open a TUN interface with the current privileges.
func (SystemService) HasTunPrivileges() (bool, error) {
	binary, err := corebin.Binary()
	if err != nil {
		return false, err
	}
	return desktop.HasTunPrivileges(binary), nil
}

// AcquireTunPrivileges asks the OS for them: "granted" (start sing-box again) or "relaunch"
// (an elevated copy is starting; quit this one).
func (SystemService) AcquireTunPrivileges() (desktop.TunPrivilegeResult, error) {
	binary, err := corebin.Binary()
	if err != nil {
		return "", err
	}
	return desktop.AcquireTunPrivileges(binary)
}

// WebviewEngine is the webview engine's name and version where the OS tells more than the user
// agent (Linux, macOS); empty otherwise.
func (SystemService) WebviewEngine() string {
	return desktop.WebviewEngine()
}

// Notify shows a desktop notification.
func (s *SystemService) Notify(title string, body string) error {
	if s.notifier == nil {
		return fmt.Errorf("notifications are unavailable")
	}
	return s.notifier.SendNotification(notifications.NotificationOptions{
		ID:    fmt.Sprintf("sing-box-client-%d", notificationCounter.Add(1)),
		Title: title,
		Body:  body,
	})
}

// LogEvent appends a line to instance/events.log: how and why this copy started and quit.
func (SystemService) LogEvent(message string) {
	instance.LogEvent("app", message)
}

// Quit exits the app; sing-box is stopped on the way out (CoreService.ServiceShutdown).
func (SystemService) Quit(reason string) {
	instance.LogEvent("app", "quit: "+reason)
	MarkQuitting()
	// After returning, so the call's answer reaches the frontend.
	go application.Get().Quit()
}

var notificationCounter atomic.Int64

// wailsVersion is the Wails module this binary was built with, e.g. "v3.0.0".
func wailsVersion() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, dep := range info.Deps {
			if dep.Path == "github.com/wailsapp/wails/v3" {
				return dep.Version
			}
		}
	}
	return ""
}
