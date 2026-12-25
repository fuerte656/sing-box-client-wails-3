package main

import (
	"embed"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/fuerte656/sing-box-client-wails-3/internal/appdata"
	"github.com/fuerte656/sing-box-client-wails-3/internal/core"
	"github.com/fuerte656/sing-box-client-wails-3/internal/desktop"
	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
	"github.com/fuerte656/sing-box-client-wails-3/internal/services"
	"github.com/fuerte656/sing-box-client-wails-3/internal/systemdns"
	"github.com/fuerte656/sing-box-client-wails-3/internal/watchdog"
)

// The Angular build (frontend/dist), served to the webview.
//
//go:embed all:frontend/dist
var assets embed.FS

// How long an elevated copy waits for the copy that started it to quit (it stops sing-box first).
const replaceTimeout = 20 * time.Second

// singleInstanceID names the app's single-instance lock and its "second launch" message.
const singleInstanceID = "io.github.singboxclient.wails"

func main() {
	if len(os.Args) > 1 && os.Args[1] == watchdog.Flag {
		watchdog.Run(os.Args[2:])
		return
	}
	waitForReplacedCopy(os.Args[1:])
	if pid := instance.RunningCopy(); pid != 0 && desktop.ShowRunningCopy(singleInstanceID) {
		instance.LogEvent("app", fmt.Sprintf("copy %d is already running: showed it instead", pid))
		return
	}

	notifier := notifications.New()
	coreService := services.NewCoreService()

	var app *application.App
	app = application.New(application.Options{
		Name:        "sing-box client",
		Description: "sing-box client for Desktop",
		Services: []application.Service{
			application.NewService(services.NewFilesService()),
			application.NewService(coreService),
			application.NewService(&services.CoreBinaryService{}),
			application.NewService(services.NewSystemService(notifier)),
			application.NewService(&services.TrayService{}),
			application.NewService(notifier),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		// The CTRL_BREAK sent to sing-box on stop reaches this process too; it must not quit the app.
		DisableDefaultSignalHandler: true,
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstanceID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				app.Event.Emit(services.EventSecondInstance)
			},
		},
		Windows: application.WindowsOptions{
			// Closing the window hides it to the tray; the app quits from the tray or the frontend.
			DisableQuitOnLastWindowClosed: true,
			WebviewUserDataPath:           webviewDataDir(),
			AdditionalBrowserArgs:         webviewDebugArgs(),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		OnShutdown: func() {
			services.MarkQuitting()
		},
		PostShutdown: func() {
			instance.Release()
		},
	})

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:   "main",
		Title:  "sing-box client",
		Width:  1100,
		Height: 760,
		// The frontend shows it once it has restored the saved position (or starts in the tray).
		Hidden: true,
		URL:    "/",
	})
	window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		if services.Quitting() {
			return
		}
		event.Cancel()
		app.Event.Emit(services.EventWindowClose)
	})

	claimInstance()
	if err := watchdog.Spawn(); err != nil {
		instance.LogEvent("app", fmt.Sprintf("watchdog unavailable: %v", err))
	}

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// waitForReplacedCopy: an elevated copy started with `--replace <pid>` waits for that copy to
// quit, as it still holds the single-instance lock and runs sing-box.
func waitForReplacedCopy(args []string) {
	for i := 0; i+1 < len(args); i++ {
		if args[i] != desktop.ReplaceFlag {
			continue
		}
		pid, err := strconv.Atoi(args[i+1])
		if err != nil || pid == os.Getpid() {
			return
		}
		if !procs.Wait(pid, replaceTimeout) {
			_ = procs.Kill(pid)
			procs.Wait(pid, 5*time.Second)
		}
		return
	}
}

// claimInstance records this copy in the lock and stops a sing-box that a crashed copy left
// running (it keeps the cache file locked: "initialize cache-file: timeout").
func claimInstance() {
	previous, err := instance.Claim()
	if err != nil {
		log.Printf("instance lock: %v", err)
	}
	// The version travels with the log, so a bug report can quote events.log without asking.
	instance.LogEvent("app", fmt.Sprintf("started (sing-box client v%s)", services.AppVersion))
	// Only a sing-box whose copy is gone: a live copy (see RunningCopy) still owns its sing-box.
	if previous != nil && previous.PID != os.Getpid() && previous.CorePID != 0 && !procs.Alive(previous.PID) {
		if stopped, graceful := core.StopOrphan(previous.CorePID, 5*time.Second); stopped {
			instance.LogEvent("app", fmt.Sprintf("stopped leftover sing-box %d (graceful: %t)", previous.CorePID, graceful))
		}
	}
	// System DNS left pointing at the TUN when both the app and its watchdog died.
	systemdns.Restore("app")
}

// webviewDebugArgs opens WebView2's DevTools protocol on SBC_WEBVIEW_DEBUG_PORT, for diagnosing
// the UI of a release build (WebView2's own environment variable is overridden by Wails).
func webviewDebugArgs() []string {
	port, err := strconv.Atoi(os.Getenv("SBC_WEBVIEW_DEBUG_PORT"))
	if err != nil || port <= 0 {
		return nil
	}
	return []string{"--remote-debugging-port=" + strconv.Itoa(port)}
}

// webviewDataDir keeps WebView2's data in the app's data folder. An elevated copy gets a folder of
// its own: files it creates there could not be written by a normal copy afterwards.
func webviewDataDir() string {
	name := "webview2"
	if desktop.IsElevated() {
		name = "webview2-admin"
	}
	dir, err := appdata.Path(name)
	if err != nil {
		return ""
	}
	return filepath.Clean(dir)
}
