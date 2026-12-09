package pairing

import (
	"os/exec"
	"strings"
)

// Host is the name clients on the local network reach this Mac by: its local
// hostname, which the Mac answers to over Bonjour, under .local.
func Host() (string, error) {
	name, err := exec.Command("scutil", "--get", "LocalHostName").Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(name)) + ".local", nil
}
