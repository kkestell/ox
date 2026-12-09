package main

import (
	_ "embed"
	"fmt"
	"log"
	"os"
	"os/exec"
	"syscall"

	"fyne.io/systray"

	"github.com/kkestell/ox/internal/children"
)

// menuBarIcon is the ring from Ox's logo, as a template image.
//
//go:embed menubar.png
var menuBarIcon []byte

// relayAgent is the launch agent make install runs ox under.
const relayAgent = "org.kestell.ox"

// runInMenuBar shows a menu bar item while run runs, and returns run's error
// once it returns. systray.Run holds the main thread, which the item needs,
// so run goes on its own goroutine. Show Ox opens the web client at
// webAddress in the default browser. Quit stops ox's launch agent and sends
// oxd SIGINT, so it stops oxd through run's one signal path. A second Quit
// kills the child processes still running and exits successfully at once, so
// launchd leaves oxd stopped.
func runInMenuBar(run func() error, webAddress string) error {
	done := make(chan error, 1)
	systray.Run(func() {
		systray.SetTemplateIcon(menuBarIcon, menuBarIcon)
		systray.SetTooltip("Ox")
		show := systray.AddMenuItem("Show Ox", "Open Ox in the default browser")
		if webAddress == "" {
			show.Disable()
		}
		quit := systray.AddMenuItem("Quit", "Stop ox, oxd, and its sessions")
		go func() {
			quits := 0
			for {
				select {
				case <-show.ClickedCh:
					if err := exec.Command("open", "http://"+webAddress).Run(); err != nil {
						log.Printf("open Ox: %v", err)
					}
				case <-quit.ClickedCh:
					if quits++; quits > 1 {
						children.KillAll()
						os.Exit(0)
					}
					stopRelay()
					_ = syscall.Kill(os.Getpid(), syscall.SIGINT)
				}
			}
		}()
		go func() {
			done <- run()
			systray.Quit()
		}()
	}, nil)
	return <-done
}

// stopRelay unloads ox's launch agent, which stops ox until the agent loads
// again at login or with make install.
func stopRelay() {
	target := fmt.Sprintf("gui/%d/%s", os.Getuid(), relayAgent)
	if out, err := exec.Command("launchctl", "bootout", target).CombinedOutput(); err != nil {
		log.Printf("stop ox: %v: %s", err, out)
	}
}
