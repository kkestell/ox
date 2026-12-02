package main

import (
	_ "embed"
	"os"
	"syscall"

	"fyne.io/systray"
)

// menuBarIcon is the ring from Ox's app icon, as a template image.
//
//go:embed menubar.png
var menuBarIcon []byte

// runInMenuBar shows a menu bar item while run runs, and returns run's error
// once it returns. systray.Run holds the main thread, which the item needs,
// so run goes on its own goroutine. Quit sends oxd SIGINT, so it stops oxd
// through run's one signal path, and a second Quit is the second signal.
func runInMenuBar(run func() error) error {
	done := make(chan error, 1)
	hideFromDock()
	systray.Run(func() {
		systray.SetTemplateIcon(menuBarIcon, menuBarIcon)
		systray.SetTooltip("Ox")
		quit := systray.AddMenuItem("Quit", "Stop oxd and its sessions")
		go func() {
			for range quit.ClickedCh {
				_ = syscall.Kill(os.Getpid(), syscall.SIGINT)
			}
		}()
		go func() {
			done <- run()
			systray.Quit()
		}()
	}, nil)
	return <-done
}
