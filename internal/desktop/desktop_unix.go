//go:build !windows

package desktop

import (
	"os"
	"os/exec"
	"strings"
)

// shQuote quotes an argument for sh.
func shQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// output runs a command and returns its trimmed stdout ("" on failure).
func output(name string, args ...string) string {
	out, err := exec.Command(name, args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// IsElevated reports whether the app runs as root.
func IsElevated() bool {
	return os.Geteuid() == 0
}
