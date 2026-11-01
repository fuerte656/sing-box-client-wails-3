package services

import (
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Events about the app and its window, for the frontend.
const (
	// EventWindowClose is a click on the window's close button; the frontend hides to the tray
	// or quits, depending on the settings.
	EventWindowClose = "window:close"
	// EventSecondInstance is another launch of the app, which exits right away: show the window.
	EventSecondInstance = "app:second-instance"
)

func init() {
	application.RegisterEvent[application.Void](EventWindowClose)
	application.RegisterEvent[application.Void](EventSecondInstance)
}

var quitting atomic.Bool

// MarkQuitting lets windows close for real from now on.
func MarkQuitting() {
	quitting.Store(true)
}

// Quitting reports whether the app is on its way out (windows may close then).
func Quitting() bool {
	return quitting.Load()
}
