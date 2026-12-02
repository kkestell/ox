//go:build !darwin

package main

// hideFromDock does nothing where there is no Dock.
func hideFromDock() {}
