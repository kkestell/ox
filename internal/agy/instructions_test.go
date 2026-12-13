package agy

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstructions(t *testing.T) {
	home, parent := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	root := filepath.Join(parent, "repo")
	work := filepath.Join(root, "work")
	write := func(dir, name, text string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf("Contents of %s:\n\n%s\n\n", path, text)
	}
	const rule = "---\ntrigger: always_on\n---\n"
	global := write(home, ".gemini/AGENTS.md", "global") + write(home, ".gemini/config/rules/one.md", rule+"home rule")
	write(parent, "AGENTS.md", "above")
	write(root, ".git", "gitdir: elsewhere")
	write(root, "CLAUDE.md", "claude")
	write(root, ".agents/rules/plain.md", "trigger: always_on")
	write(root, ".agents/rules/optional.md", "---\ntrigger: model_decision\n---\ntrigger: always_on")
	write(work, "AGENTS.override.md", "override")
	write(work, "child/AGENTS.md", "child")
	want := global + write(root, "AGENTS.md", "root") + write(root, "GEMINI.md", "gemini") +
		write(root, ".agents/rules/one.md", rule+"project rule") + write(work, "AGENTS.md", "workspace") +
		write(work, ".agents/AGENTS.md", "agents") + write(work, ".agents/GEMINI.md", "local")
	if got := instructions(work); got != strings.TrimSpace(want) {
		t.Errorf("in repository: %q, want %q", got, want)
	}
	outside := filepath.Join(parent, "other")
	want = global + write(outside, "AGENTS.md", "outside")
	if got := instructions(outside); got != strings.TrimSpace(want) {
		t.Errorf("outside repository: %q, want %q", got, want)
	}
}
