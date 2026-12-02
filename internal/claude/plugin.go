package claude

import (
	"os"
	"path/filepath"
)

// pluginManifest names the plugin ox, so Claude lists each of its skills as
// ox:<name>.
const pluginManifest = `{"name":"ox","version":"0.0.1"}` + "\n"

// WritePlugin makes dir a Claude Code plugin named ox whose skills are the
// skills directory: dir/.claude-plugin/plugin.json and a dir/skills symlink to
// skills. Claude reads the skills through the symlink each time it starts, and
// a missing skills directory gives the plugin no skills. Each file is
// replaced by a rename, so a Claude starting meanwhile reads the old file or
// the new one.
func WritePlugin(dir, skills string) error {
	manifest := filepath.Join(dir, ".claude-plugin")
	if err := os.MkdirAll(manifest, 0o755); err != nil {
		return err
	}
	if err := replace(filepath.Join(manifest, "plugin.json"), func(tmp string) error {
		return os.WriteFile(tmp, []byte(pluginManifest), 0o644)
	}); err != nil {
		return err
	}
	return replace(filepath.Join(dir, "skills"), func(tmp string) error {
		return os.Symlink(skills, tmp)
	})
}

// replace creates path's replacement with create, at a temporary path beside
// it, and renames it over path.
func replace(path string, create func(tmp string) error) error {
	tmp := path + ".tmp" + newUUID()
	if err := create(tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
