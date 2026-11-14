package systemdns

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"strings"

	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
)

// Override sets every enabled network service's DNS to addr, saving the previous servers
// first. It needs root (the app runs as root for TUN); without it, it does nothing.
func Override(addr netip.Addr) error {
	if os.Geteuid() != 0 || !addr.IsValid() {
		return nil
	}
	services, err := networkServices()
	if err != nil {
		return err
	}
	// A backup left by a crash still holds the real servers; the system now has the TUN address.
	if _, _, err := readBackup(); err != nil {
		saved := backup{}
		for _, service := range services {
			saved[service] = dnsServers(service)
		}
		path, err := backupPath()
		if err != nil {
			return err
		}
		data, _ := json.Marshal(saved)
		if err := os.WriteFile(path, data, 0o644); err != nil {
			return err
		}
	}
	var errs []error
	for _, service := range services {
		errs = append(errs, setDNSServers(service, []string{addr.String()}))
	}
	instance.LogEvent("app", fmt.Sprintf("system DNS set to %s (%s)", addr, strings.Join(services, ", ")))
	return errors.Join(errs...)
}

// Restore puts back the servers saved by Override, if any, then deletes the backup. The backup
// is kept when that fails (e.g. not root), for a later Restore.
func Restore(who string) {
	saved, path, err := readBackup()
	if err != nil {
		return
	}
	if os.Geteuid() != 0 {
		instance.LogEvent(who, "system DNS not restored: needs administrator privileges")
		return
	}
	var errs []error
	for service, servers := range saved {
		errs = append(errs, setDNSServers(service, servers))
	}
	if err := errors.Join(errs...); err != nil {
		instance.LogEvent(who, fmt.Sprintf("system DNS restore failed: %v", err))
		return
	}
	_ = os.Remove(path)
	instance.LogEvent(who, "system DNS restored")
}

// networkServices lists the enabled network services (Wi-Fi, Ethernet, ...).
func networkServices() ([]string, error) {
	out, err := exec.Command("networksetup", "-listallnetworkservices").Output()
	if err != nil {
		return nil, fmt.Errorf("networksetup: %w", err)
	}
	var services []string
	for i, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		// The first line explains that '*' marks a disabled service.
		if i == 0 || line == "" || strings.HasPrefix(line, "*") {
			continue
		}
		services = append(services, line)
	}
	return services, nil
}

// dnsServers are the servers set by hand on a service; none when they come from DHCP.
func dnsServers(service string) []string {
	out, err := exec.Command("networksetup", "-getdnsservers", service).Output()
	if err != nil {
		return nil
	}
	var servers []string
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		// "There aren't any DNS Servers set on Wi-Fi."
		if _, err := netip.ParseAddr(strings.TrimSpace(line)); err == nil {
			servers = append(servers, strings.TrimSpace(line))
		}
	}
	return servers
}

// setDNSServers sets a service's servers; none goes back to DHCP's.
func setDNSServers(service string, servers []string) error {
	if len(servers) == 0 {
		servers = []string{"empty"}
	}
	args := append([]string{"-setdnsservers", service}, servers...)
	if out, err := exec.Command("networksetup", args...).CombinedOutput(); err != nil {
		return fmt.Errorf("%s: %s", service, strings.TrimSpace(string(out)))
	}
	return nil
}
