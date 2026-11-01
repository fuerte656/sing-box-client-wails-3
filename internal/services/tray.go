package services

import (
	"context"
	"embed"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed trayicons/*.png
var trayIcons embed.FS

// Events the tray emits to the frontend.
const (
	// EventTrayItem carries the ID of the menu item that was clicked (string).
	EventTrayItem = "tray:item"
	// EventTrayActivate is a click on the icon itself (show or hide the window).
	EventTrayActivate = "tray:activate"
)

func init() {
	application.RegisterEvent[string](EventTrayItem)
	application.RegisterEvent[application.Void](EventTrayActivate)
}

// TrayItem is one entry of the tray menu, as the frontend describes it.
type TrayItem struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Separator bool   `json:"separator,omitempty"`
	Disabled  bool   `json:"disabled,omitempty"`
	// Checked shows a check mark; nil for a plain item.
	Checked *bool `json:"checked,omitempty"`
}

// TrayService owns the tray icon. The frontend decides what the menu holds (it knows the
// service status, profiles, Clash modes) and gets the clicks back as events.
type TrayService struct {
	mu   sync.Mutex
	tray *application.SystemTray
}

func (t *TrayService) ServiceStartup(context.Context, application.ServiceOptions) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	app := application.Get()
	t.tray = app.SystemTray.New()
	t.tray.SetTooltip("sing-box client")
	t.tray.SetIcon(trayIcon("stopped"))
	t.tray.OnClick(func() { app.Event.Emit(EventTrayActivate) })
	return nil
}

// SetStatus switches the icon: running, stopped or busy.
func (t *TrayService) SetStatus(status string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.tray != nil {
		t.tray.SetIcon(trayIcon(status))
	}
}

// SetTooltip sets the text shown when hovering the icon.
func (t *TrayService) SetTooltip(text string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.tray != nil {
		t.tray.SetTooltip(text)
	}
}

// SetMenu replaces the menu.
func (t *TrayService) SetMenu(items []TrayItem) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.tray == nil {
		return
	}
	app := application.Get()
	menu := application.NewMenu()
	for _, item := range items {
		if item.Separator {
			menu.AddSeparator()
			continue
		}
		var entry *application.MenuItem
		if item.Checked != nil {
			entry = menu.AddCheckbox(item.Text, *item.Checked)
		} else {
			entry = menu.Add(item.Text)
		}
		entry.SetEnabled(!item.Disabled)
		id := item.ID
		entry.OnClick(func(*application.Context) { app.Event.Emit(EventTrayItem, id) })
	}
	t.tray.SetMenu(menu)
}

func trayIcon(status string) []byte {
	if status != "running" && status != "busy" {
		status = "stopped"
	}
	data, _ := trayIcons.ReadFile("trayicons/" + status + ".png")
	return data
}
