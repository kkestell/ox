package pi

import (
	_ "embed"
	"os"
	"path/filepath"
)

// extension is Ox's Pi extension, which every Pi session loads.
//
//go:embed ox.js
var extension []byte

// WriteExtension writes Ox's Pi extension to path, replacing it by a rename,
// so a Pi starting meanwhile reads the old file or the new one.
func WriteExtension(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".ox-*.js")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(extension); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
