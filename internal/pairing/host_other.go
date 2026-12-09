//go:build !darwin

package pairing

import (
	"os"
	"strings"
)

// Host is the name clients on the local network reach this machine by: its
// hostname's first label, which mDNS answers to, under .local.
func Host() (string, error) {
	name, err := os.Hostname()
	if err != nil {
		return "", err
	}
	label, _, _ := strings.Cut(name, ".")
	return label + ".local", nil
}
