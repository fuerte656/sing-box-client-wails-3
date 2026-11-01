package desktop

import (
	"bufio"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// Capabilities sing-box needs for a TUN inbound with auto_route (see sing-box docs, Linux).
const tunCapabilities = "cap_net_admin,cap_net_raw,cap_net_bind_service+ep"

func platformInfo() Info {
	return Info{
		TunPrivilegeAction: "Grant TUN permission",
		TunPrivilegeHint: "This profile uses a TUN inbound. Grant the sing-box binary the network capabilities it needs " +
			"(setcap, asks for your password once; repeat after updating the core).",
	}
}

// RevealFile asks the desktop's file manager to select the file (freedesktop FileManager1),
// else opens its folder.
func RevealFile(path string) error {
	uri := (&url.URL{Scheme: "file", Path: path}).String()
	err := exec.Command("dbus-send", "--session", "--print-reply", "--dest=org.freedesktop.FileManager1",
		"/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems",
		"array:string:"+uri, "string:").Run()
	if err == nil {
		return nil
	}
	return OpenFolder(filepath.Dir(path))
}

func OpenFolder(path string) error {
	return xdgOpen(path, "no file manager found")
}

func OpenURL(url string) error {
	return xdgOpen(url, "no browser found")
}

// Terminal emulators tried in order, each with how it runs `sh -c <command>`.
var terminals = []struct {
	program string
	args    func(shellCommand string) []string
}{
	{"x-terminal-emulator", func(c string) []string { return []string{"-e", "sh", "-c", c} }},
	{"gnome-terminal", func(c string) []string { return []string{"--", "sh", "-c", c} }},
	{"konsole", func(c string) []string { return []string{"-e", "sh", "-c", c} }},
	{"xfce4-terminal", func(c string) []string { return []string{"-x", "sh", "-c", c} }},
	{"kitty", func(c string) []string { return []string{"sh", "-c", c} }},
	{"alacritty", func(c string) []string { return []string{"-e", "sh", "-c", c} }},
	{"xterm", func(c string) []string { return []string{"-e", "sh", "-c", c} }},
}

// OpenTerminal runs an interactive command (already quoted for sh) in the first installed terminal.
func OpenTerminal(command string, title string) error {
	shellCommand := fmt.Sprintf(`printf '\033]0;%%s\007' %s; %s; echo; printf 'Press Enter to close'; read _`, shQuote(title), command)
	tried := make([]string, 0, len(terminals))
	for _, t := range terminals {
		tried = append(tried, t.program)
		path, err := exec.LookPath(t.program)
		if err != nil {
			continue
		}
		cmd := exec.Command(path, t.args(shellCommand)...)
		if cmd.Start() == nil {
			return cmd.Process.Release()
		}
	}
	return fmt.Errorf("no terminal emulator found (tried %s)", strings.Join(tried, ", "))
}

// HasTunPrivileges: root, or the sing-box binary has the network capabilities (setcap).
func HasTunPrivileges(binary string) bool {
	if os.Geteuid() == 0 {
		return true
	}
	return strings.Contains(output("getcap", binary), "cap_net_admin")
}

// AcquireTunPrivileges gives only the sing-box binary the capabilities, so the app keeps running
// as the user. pkexec asks for the password (it needs a polkit agent, missing in WSL and minimal
// desktops).
func AcquireTunPrivileges(binary string) (TunPrivilegeResult, error) {
	out, err := exec.Command("pkexec", "setcap", tunCapabilities, binary).CombinedOutput()
	if err == nil && HasTunPrivileges(binary) {
		return TunGranted, nil
	}
	message := strings.TrimSpace(string(out))
	if message != "" {
		message += "\n\n"
	}
	return "", errors.New(message + "Run this in a terminal, then start again:\nsudo setcap " + tunCapabilities + " " + shQuote(binary))
}

var webkitLibrary = regexp.MustCompile(`/\S*libwebkit\S*gtk\S*\.so\S*`)

// WebviewEngine is the WebKitGTK version this process has loaded, from the package that owns the
// library, e.g. "WebKitGTK 2.48.3". The user agent can't tell: its WebKit (605.1.15) and Safari
// ("Version/60.5") numbers are fixed.
func WebviewEngine() string {
	maps, err := os.Open("/proc/self/maps")
	if err != nil {
		return ""
	}
	defer maps.Close()
	library := ""
	for scanner := bufio.NewScanner(maps); scanner.Scan(); {
		if m := webkitLibrary.FindString(scanner.Text()); m != "" {
			library = m
			break
		}
	}
	if library == "" {
		return ""
	}
	if real, err := filepath.EvalSymlinks(library); err == nil {
		library = real
	}
	version := packageVersion(library)
	// Distribution revision (2.48.3-0ubuntu0.22.04.1, 2.48.3-1) and epoch (1:2.48.3) are dropped.
	if i := strings.IndexByte(version, ':'); i >= 0 {
		version = version[i+1:]
	}
	if i := strings.IndexByte(version, '-'); i >= 0 {
		version = version[:i]
	}
	if version == "" {
		return ""
	}
	return "WebKitGTK " + version
}

// packageVersion asks dpkg, rpm or pacman for the version of the package owning file.
func packageVersion(file string) string {
	if _, err := exec.LookPath("dpkg-query"); err == nil {
		owner := output("dpkg-query", "-S", file)
		if i := strings.Index(owner, ": "); i > 0 {
			return output("dpkg-query", "-W", "-f=${Version}", strings.Split(owner[:i], ", ")[0])
		}
		return ""
	}
	if _, err := exec.LookPath("rpm"); err == nil {
		return output("rpm", "-qf", "--qf", "%{VERSION}", file)
	}
	if _, err := exec.LookPath("pacman"); err == nil {
		if pkg := output("pacman", "-Qqo", file); pkg != "" {
			fields := strings.Fields(output("pacman", "-Q", strings.Split(pkg, "\n")[0]))
			if len(fields) == 2 {
				return fields[1]
			}
		}
	}
	return ""
}

func xdgOpen(target string, fallback string) error {
	out, err := exec.Command("xdg-open", target).CombinedOutput()
	if err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return errors.New(msg)
		}
		return errors.New(fallback)
	}
	return nil
}
