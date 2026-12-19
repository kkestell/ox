package main

import (
	_ "embed"
	"os"
	"syscall"

	"fyne.io/systray"

	"github.com/kkestell/ox/internal/children"
)

// menuBarIcon is the ring from Ox's logo, as a template image.
//
//go:embed menubar.png
var menuBarIcon []byte

// runInMenuBar shows a menu bar item while run runs, and returns run's error
// once it returns. systray.Run holds the main thread, which the item needs,
// so run goes on its own goroutine. Quit sends oxd SIGINT, so it stops
// through run's one signal path. A second Quit kills the child processes
// still running and exits successfully at once, so launchd leaves oxd stopped.
func runInMenuBar(run func() error) error {
	done := make(chan error, 1)
	systray.Run(func() {
		systray.SetTemplateIcon(menuBarIcon, menuBarIcon)
		systray.SetTooltip("Ox")
		quit := systray.AddMenuItem("Quit", "Stop oxd and its sessions")
		go func() {
			<-quit.ClickedCh
			_ = syscall.Kill(os.Getpid(), syscall.SIGINT)
			<-quit.ClickedCh
			children.KillAll()
			os.Exit(0)
		}()
		go func() {
			done <- run()
			systray.Quit()
		}()
	}, nil)
	return <-done
}
