//go:build !darwin

package systemdns

import "net/netip"

// Override: only macOS needs it; elsewhere sing-box's TUN takes over DNS itself.
func Override(netip.Addr) error { return nil }

// Restore: nothing is ever changed on this OS.
func Restore(string) {}
