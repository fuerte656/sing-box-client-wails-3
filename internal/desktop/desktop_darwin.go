package desktop

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

func platformInfo() Info {
	return Info{
		TunPrivilegeAction: "Restart as administrator",
		TunPrivilegeHint: "This profile uses a TUN inbound, which requires running the client as root. " +
			"macOS will ask for an administrator password.",
	}
}

func RevealFile(path string) error {
	return run("Failed to reveal file in Finder", "open", "-R", path)
}

func OpenFolder(path string) error {
	return run("Failed to open folder in Finder", "open", path)
}

func OpenURL(url string) error {
	return run("Failed to open the browser", "open", url)
}

// OpenTerminal runs an interactive command (already quoted for sh) in Terminal.app.
func OpenTerminal(command string, title string) error {
	shellCommand := fmt.Sprintf(`printf '\033]0;%%s\007' %s; %s`, shQuote(title), command)
	script := "tell application \"Terminal\"\n  activate\n  do script " + appleScriptString(shellCommand) + "\nend tell"
	return run("Failed to open Terminal", "osascript", "-e", script)
}

func HasTunPrivileges(string) bool {
	return os.Geteuid() == 0
}

// AcquireTunPrivileges relaunches the app as root through the standard administrator prompt;
// the new copy waits for this one to quit (see ReplaceFlag).
func AcquireTunPrivileges(string) (TunPrivilegeResult, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	// `launchctl asuser` starts the root copy in this user's login session. Started straight from
	// `do shell script`, it would sit outside it: its window still draws, but it can't reach the
	// session's Dock, menu bar (tray icon), pasteboard or Launch Services.
	command := fmt.Sprintf("launchctl asuser %d %s %s %d >/dev/null 2>&1 &", os.Getuid(), shQuote(exe), ReplaceFlag, os.Getpid())
	script := "do shell script " + appleScriptString(command) + " with administrator privileges"
	if out, err := exec.Command("osascript", "-e", script).CombinedOutput(); err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return "", errors.New(msg)
		}
		return "", errors.New("elevation was cancelled")
	}
	return TunRelaunch, nil
}

// WebviewEngine is the system WebKit framework WKWebView uses, and the Safari release it shipped
// with, e.g. "WebKit 20621.1.15.11.10 (Safari 18.5)". WKWebView's user agent only says
// "AppleWebKit/605.1.15", a number frozen for years.
func WebviewEngine() string {
	webkit := output("defaults", "read", "/System/Library/Frameworks/WebKit.framework/Resources/Info", "CFBundleVersion")
	if webkit == "" {
		return ""
	}
	if safari := output("defaults", "read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString"); safari != "" {
		return "WebKit " + webkit + " (Safari " + safari + ")"
	}
	return "WebKit " + webkit
}

// appleScriptString is s as an AppleScript string literal.
func appleScriptString(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

func run(fallback string, name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return errors.New(msg)
		}
		return errors.New(fallback)
	}
	return nil
}
