package services

import (
	"context"
	"fmt"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/fuerte656/sing-box-client-wails-3/internal/core"
	"github.com/fuerte656/sing-box-client-wails-3/internal/corebin"
	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
	"github.com/fuerte656/sing-box-client-wails-3/internal/systemdns"
)

// Events the core services emit to the frontend.
const (
	// EventCoreOutput carries a chunk of sing-box's stdout/stderr (string).
	EventCoreOutput = "core:output"
	// EventCoreExit carries sing-box's exit code (int), however it ended.
	EventCoreExit = "core:exit"
	// EventCoreInstallStage carries the install stage: downloading, extracting, installing.
	EventCoreInstallStage = "core:install-stage"
)

func init() {
	application.RegisterEvent[string](EventCoreOutput)
	application.RegisterEvent[int](EventCoreExit)
	application.RegisterEvent[string](EventCoreInstallStage)
}

// CoreService runs sing-box: the frontend prepares the configuration, the backend owns the process.
type CoreService struct {
	supervisor *core.Supervisor
}

func NewCoreService() *CoreService {
	return &CoreService{supervisor: core.NewSupervisor(core.Events{
		Output: func(chunk string) { application.Get().Event.Emit(EventCoreOutput, chunk) },
		Exit: func(code int) {
			// However sing-box ended, the system DNS goes back before the frontend hears of it.
			systemdns.Restore("app")
			application.Get().Event.Emit(EventCoreExit, code)
		},
	})}
}

// Start runs `sing-box run -c <config> -D <workDir> --disable-color` and returns its PID.
func (s *CoreService) Start(configPath string, workDir string) (int, error) {
	binary, err := corebin.Binary()
	if err != nil {
		return 0, err
	}
	configPath, workDir = filepath.FromSlash(configPath), filepath.FromSlash(workDir)
	// Before sing-box starts, so its exit (however early) always finds the backup to restore.
	if err := systemdns.Override(systemdns.TunDNSAddress(configPath)); err != nil {
		instance.LogEvent("app", fmt.Sprintf("system DNS override: %v", err))
	}
	pid, err := s.supervisor.Start(binary, []string{"run", "-c", configPath, "-D", workDir, "--disable-color"}, workDir)
	if err != nil {
		systemdns.Restore("app")
	}
	return pid, err
}

// Stop interrupts sing-box (so it restores the system proxy), killing it after timeoutMs.
// It returns whether the graceful stop worked.
func (s *CoreService) Stop(timeoutMs int) (bool, error) {
	return s.supervisor.Stop(time.Duration(timeoutMs) * time.Millisecond)
}

// Kill ends sing-box at once; the last resort when quitting hangs.
func (s *CoreService) Kill() {
	s.supervisor.Kill()
}

// PID of the running sing-box, or 0.
func (s *CoreService) PID() int {
	return s.supervisor.PID()
}

// ServiceShutdown (called by Wails when the app quits) stops a sing-box still running, so a quit
// from anywhere (tray, a second instance, the OS) never leaves it behind.
func (s *CoreService) ServiceShutdown() error {
	if s.supervisor.PID() != 0 {
		_, _ = s.supervisor.Stop(5 * time.Second)
	}
	return nil
}

// CoreBinaryService manages the sing-box binary in <data>/core.
type CoreBinaryService struct{}

// BinaryPath is the native path of the sing-box executable (it may not exist yet).
func (CoreBinaryService) BinaryPath() (string, error) {
	return corebin.Binary()
}

// CoreDir is the folder holding the binary, with forward slashes.
func (CoreBinaryService) CoreDir() (string, error) {
	dir, err := corebin.Dir()
	return filepath.ToSlash(dir), err
}

// Version of the installed binary, e.g. "1.14.4"; empty when it is missing.
func (CoreBinaryService) Version() string {
	return corebin.Version()
}

// Check runs `sing-box check` on a configuration: empty when valid, else the error output.
func (CoreBinaryService) Check(content string) (string, error) {
	return corebin.Check(content)
}

// Schema returns the JSON Schema of the installed sing-box binary (sing-box 1.14+), for the
// configuration editor's completion.
func (CoreBinaryService) Schema() (string, error) {
	return corebin.Schema()
}

// GenerateTailcatKeypair runs `sing-box generate tailcat-keypair` (sing-box 1.15+): a fresh
// Tailcat identity whose private key goes into the profile, public key to the peers.
func (CoreBinaryService) GenerateTailcatKeypair() (*corebin.TailcatKeypair, error) {
	return corebin.GenerateTailcatKeypair()
}

// ReleaseAssetName is the release asset for this OS and CPU, e.g. sing-box-1.14.4-windows-amd64.zip.
func (CoreBinaryService) ReleaseAssetName(version string) string {
	return corebin.ReleaseAssetName(version)
}

// Install downloads a release asset and installs it; sing-box must be stopped first.
// sha256 (bare hex or "sha256:...", as GitHub's releases API reports an asset's digest) is
// verified against the download; empty skips the check. The previous binary is kept as a
// backup that RestorePrevious can put back. Progress is reported as EventCoreInstallStage.
func (CoreBinaryService) Install(ctx context.Context, downloadURL string, sha256 string) error {
	return corebin.Install(ctx, downloadURL, "sing-box-client", sha256, func(stage string) {
		application.Get().Event.Emit(EventCoreInstallStage, stage)
	})
}

// RestorePrevious puts the binary saved by the last install back, undoing an update whose
// configuration check failed; it reports whether a backup existed.
func (CoreBinaryService) RestorePrevious() (bool, error) {
	return corebin.RestorePrevious()
}
