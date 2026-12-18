// Package paths places Ox's files in the XDG base directories, each beneath
// an ox directory. Whoever creates a file creates its directory.
package paths

import (
	"os"
	"path/filepath"
)

// Config is the configuration file, beneath $XDG_CONFIG_HOME or ~/.config.
func Config() (string, error) {
	return file("XDG_CONFIG_HOME", ".config", "config.json")
}

// Skills is the directory of the user's skills, beside the configuration file
// beneath $XDG_CONFIG_HOME or ~/.config.
func Skills() (string, error) {
	return file("XDG_CONFIG_HOME", ".config", "skills")
}

// Plugin is the directory of the Claude Code plugin oxd generates, beneath
// $XDG_DATA_HOME or ~/.local/share.
func Plugin() (string, error) {
	return file("XDG_DATA_HOME", filepath.Join(".local", "share"), "plugin")
}

// Pi is the file of the Pi extension oxd generates, beneath $XDG_DATA_HOME or
// ~/.local/share.
func Pi() (string, error) {
	return file("XDG_DATA_HOME", filepath.Join(".local", "share"), filepath.Join("pi", "ox.js"))
}

// Agy is the directory oxd adds to agy sessions, beneath $XDG_DATA_HOME or
// ~/.local/share.
func Agy() (string, error) {
	return file("XDG_DATA_HOME", filepath.Join(".local", "share"), "agy")
}

// Database is the database file, beneath $XDG_STATE_HOME or ~/.local/state.
func Database() (string, error) {
	return file("XDG_STATE_HOME", filepath.Join(".local", "state"), "ox.db")
}

// Pairing is the file of the pairing oxd generates, beneath
// $XDG_STATE_HOME or ~/.local/state.
func Pairing() (string, error) {
	return file("XDG_STATE_HOME", filepath.Join(".local", "state"), "pairing.json")
}

// Worktrees is the directory of session worktrees, beneath $XDG_DATA_HOME or
// ~/.local/share.
func Worktrees() (string, error) {
	return file("XDG_DATA_HOME", filepath.Join(".local", "share"), "worktrees")
}

// ShellOutput is the directory of shell commands' full output, beneath
// $XDG_STATE_HOME or ~/.local/state.
func ShellOutput() (string, error) {
	return file("XDG_STATE_HOME", filepath.Join(".local", "state"), "shell-output")
}

// Socket is oxd's socket, beneath $XDG_RUNTIME_DIR, or beside the database
// when that is unset, as it is on macOS.
func Socket() (string, error) {
	if dir := os.Getenv("XDG_RUNTIME_DIR"); dir != "" {
		return filepath.Join(dir, "ox", "oxd.sock"), nil
	}
	return file("XDG_STATE_HOME", filepath.Join(".local", "state"), "oxd.sock")
}

// file is name beneath the directory in variable, or beneath fallback in the
// home directory when variable is unset.
func file(variable, fallback, name string) (string, error) {
	dir := os.Getenv(variable)
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, fallback)
	}
	return filepath.Join(dir, "ox", name), nil
}
