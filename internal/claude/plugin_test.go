package claude

import (
	"os"
	"path/filepath"
	"testing"
)

// The plugin is named ox and its skills are the skills directory, whether
// that exists yet or not, and writing it again points it at the directory
// given last.
func TestWritePlugin(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "plugin")
	missing := filepath.Join(t.TempDir(), "skills")
	if err := WritePlugin(dir, missing); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, ".claude-plugin", "plugin.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"name":"ox","version":"0.0.1"}`+"\n" {
		t.Errorf("plugin.json %q", data)
	}
	if target, err := os.Readlink(filepath.Join(dir, "skills")); err != nil || target != missing {
		t.Errorf("skills links to %q (%v), want %q", target, err, missing)
	}

	skills := t.TempDir()
	if err := os.MkdirAll(filepath.Join(skills, "echo"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skills, "echo", "SKILL.md"), []byte("echo"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := WritePlugin(dir, skills); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "skills", "echo", "SKILL.md")); err != nil || string(data) != "echo" {
		t.Errorf("skill through the plugin: %q, %v", data, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Errorf("plugin directory holds %v, want .claude-plugin and skills", entries)
	}
}
