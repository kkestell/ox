package skills

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// Read names skills as Claude does, skips what Claude would not offer, and
// sorts the rest by name.
func TestRead(t *testing.T) {
	dir := t.TempDir()
	write := func(path, text string) {
		t.Helper()
		path = filepath.Join(dir, path)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("full/SKILL.md", "---\nname: echo\ndescription: Echo the arguments.\nargument-hint: <text>\nuser-invocable: Yes\n---\nEcho $ARGUMENTS.\n")
	write("quoted/SKILL.md", "---\nname: \"quoted\"\ndescription: 'Say: it.'\n---\n")
	write("folded/SKILL.md", "---\ndescription: >\n  Fold these\n  lines.\nargument-hint: \"[n]\"\n---\n")
	write("bare/SKILL.md", "Just a body.\n")
	write("unclosed/SKILL.md", "---\nname: other\ndescription: Never closed.\n")
	write("spaced/SKILL.md", "---\nname: two words\ndescription: Spaced.\n---\n")
	write("hidden/SKILL.md", "---\nuser-invocable: false\n---\n")
	write("hidden-no/SKILL.md", "---\nuser-invocable: no\n---\n")
	write("empty/README.md", "Not a skill.\n")
	write("file.md", "Not a skill either.\n")
	write("a-first/SKILL.md", "---\nname: same\ndescription: First.\n---\n")
	write("b-second/SKILL.md", "---\nname: same\ndescription: Second.\n---\n")
	write("has space/SKILL.md", "---\ndescription: Cannot run.\n---\n")

	got, err := Read(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []Skill{
		{Name: "bare"},
		{Name: "echo", Description: "Echo the arguments.", ArgumentHint: "<text>"},
		{Name: "folded", Description: "Fold these lines.", ArgumentHint: "[n]"},
		{Name: "quoted", Description: "Say: it."},
		{Name: "same", Description: "First."},
		{Name: "spaced", Description: "Spaced."},
		{Name: "unclosed"},
	}
	if !slices.Equal(got, want) {
		t.Errorf("Read gave\n%+v\nwant\n%+v", got, want)
	}

	for _, missing := range []string{filepath.Join(dir, "missing"), ""} {
		got, err := Read(missing)
		if err != nil || got == nil || len(got) != 0 {
			t.Errorf("Read(%q) gave %#v, %v; want an empty list", missing, got, err)
		}
	}
}
