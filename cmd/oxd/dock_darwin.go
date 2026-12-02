package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit
#import <AppKit/AppKit.h>

static void hideFromDock(void) {
	[[NSApplication sharedApplication] setActivationPolicy:NSApplicationActivationPolicyAccessory];
}
*/
import "C"

// hideFromDock makes oxd an accessory app: it has a menu bar item and no Dock
// icon, although it runs from inside Ox.app's bundle, whose Info.plist makes
// it a regular app. It runs on the main thread before the item's run loop.
func hideFromDock() {
	C.hideFromDock()
}
