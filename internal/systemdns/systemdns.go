// Package systemdns points the system's DNS at sing-box's TUN while it runs.
//
// On macOS, TUN auto_route only adds catch-all routes (0.0.0.0/1, 128.0.0.0/1). A DNS server on
// the local network (usually the router) has a more specific route, so lookups to it go straight
// out of the physical interface: sing-box never sees them, and its hijack-dns rule and DNS
// servers (an ad-blocking one, say) are bypassed. While sing-box runs, the system DNS is set to
// an address inside the TUN subnet, so every lookup enters the tunnel and is hijacked.
//
// The previous servers are saved to <data>/instance/dns-backup.json before the change and put
// back when sing-box exits. The backup outlives a crash: the watchdog, or the next start of the
// app, restores it.
package systemdns

import (
	"encoding/json"
	"net/netip"
	"os"
	"path/filepath"

	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
)

// backup is what the system used before Override, by network service. An empty list means the
// servers came from DHCP (none set by hand).
type backup map[string][]string

// tunConfig is the part of a sing-box config that decides whether DNS must be redirected.
type tunConfig struct {
	Inbounds []struct {
		Type      string   `json:"type"`
		AutoRoute bool     `json:"auto_route"`
		Address   []string `json:"address"`
	} `json:"inbounds"`
	Route struct {
		Rules []json.RawMessage `json:"rules"`
	} `json:"route"`
}

// TunDNSAddress is the address to use as the system DNS for the config at path: the peer of
// the TUN inbound's first IPv4 address (172.19.0.2 for 172.19.0.1/30). It is invalid when the
// config has no TUN inbound with auto_route, or no hijack-dns rule to answer the lookups (then
// pointing the system there would break DNS), or can't be read.
func TunDNSAddress(path string) netip.Addr {
	data, err := os.ReadFile(path)
	if err != nil {
		return netip.Addr{}
	}
	var config tunConfig
	if json.Unmarshal(data, &config) != nil || !hasHijackDNS(config.Route.Rules) {
		return netip.Addr{}
	}
	for _, inbound := range config.Inbounds {
		if inbound.Type != "tun" || !inbound.AutoRoute {
			continue
		}
		for _, address := range inbound.Address {
			prefix, err := netip.ParsePrefix(address)
			if err != nil || !prefix.Addr().Is4() || prefix.Bits() > 30 {
				continue
			}
			if peer := prefix.Addr().Next(); prefix.Contains(peer) {
				return peer
			}
		}
	}
	return netip.Addr{}
}

// hasHijackDNS: some route rule (at the top level or inside a logical rule) hijacks DNS.
func hasHijackDNS(rules []json.RawMessage) bool {
	for _, raw := range rules {
		var rule struct {
			Action string            `json:"action"`
			Rules  []json.RawMessage `json:"rules"`
		}
		if json.Unmarshal(raw, &rule) != nil {
			continue
		}
		if rule.Action == "hijack-dns" || hasHijackDNS(rule.Rules) {
			return true
		}
	}
	return false
}

func backupPath() (string, error) {
	dir, err := instance.Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "dns-backup.json"), nil
}

func readBackup() (backup, string, error) {
	path, err := backupPath()
	if err != nil {
		return nil, "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, path, err
	}
	var saved backup
	if err := json.Unmarshal(data, &saved); err != nil {
		return nil, path, err
	}
	return saved, path, nil
}
