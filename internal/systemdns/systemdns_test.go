package systemdns

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTunDNSAddress(t *testing.T) {
	tests := []struct {
		name   string
		config string
		want   string
	}{
		{"tun with hijack-dns", `{"inbounds":[{"type":"tun","auto_route":true,"address":["172.19.0.1/30","fdfe:dcba:9876::1/126"]}],
			"route":{"rules":[{"action":"sniff"},{"protocol":"dns","action":"hijack-dns"}]}}`, "172.19.0.2"},
		{"hijack-dns inside a logical rule", `{"inbounds":[{"type":"tun","auto_route":true,"address":["10.0.0.1/24"]}],
			"route":{"rules":[{"type":"logical","mode":"or","rules":[{"port":53}],"action":"route","outbound":"x"},
			{"type":"logical","mode":"or","rules":[{"protocol":"dns","action":"hijack-dns"}]}]}}`, "10.0.0.2"},
		{"no hijack-dns", `{"inbounds":[{"type":"tun","auto_route":true,"address":["172.19.0.1/30"]}],"route":{"rules":[]}}`, ""},
		{"no auto_route", `{"inbounds":[{"type":"tun","address":["172.19.0.1/30"]}],"route":{"rules":[{"action":"hijack-dns"}]}}`, ""},
		{"no tun", `{"inbounds":[{"type":"mixed"}],"route":{"rules":[{"action":"hijack-dns"}]}}`, ""},
		{"IPv6 only, or a /32", `{"inbounds":[{"type":"tun","auto_route":true,"address":["fdfe::1/126","172.19.0.1/32"]}],
			"route":{"rules":[{"action":"hijack-dns"}]}}`, ""},
		{"not JSON", `{`, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.json")
			if err := os.WriteFile(path, []byte(test.config), 0o644); err != nil {
				t.Fatal(err)
			}
			got := ""
			if addr := TunDNSAddress(path); addr.IsValid() {
				got = addr.String()
			}
			if got != test.want {
				t.Errorf("TunDNSAddress = %q, want %q", got, test.want)
			}
		})
	}
	if addr := TunDNSAddress(filepath.Join(t.TempDir(), "missing.json")); addr.IsValid() {
		t.Errorf("missing file: got %s", addr)
	}
}
