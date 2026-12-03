//go:build !darwin

package openrouter

import "errors"

// Keychain is a generic-password item in the macOS Keychain.
type Keychain struct {
	Service, Account, Label string
}

var errNoKeychain = errors.New("the Keychain needs macOS")

func (Keychain) Get() (string, error) { return "", errNoKeychain }
func (Keychain) Set(string) error     { return errNoKeychain }
func (Keychain) Clear() error         { return errNoKeychain }
