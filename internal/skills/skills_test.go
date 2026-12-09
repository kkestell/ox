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
	write("hidden/SKILL.md", "---\nuser-invocable: false\n---\nModel only.\n")
	write("hidden-no/SKILL.md", "---\nuser-invocable: no\ndisable-model-invocation: true\n---\n")
	write("explicit/SKILL.md", "---\ndisable-model-invocation: Yes\n---\nUser only.\n")
	write("empty/README.md", "Not a skill.\n")
	write("file.md", "Not a skill either.\n")
	write("a-first/SKILL.md", "---\nname: same\ndescription: First.\n---\nFirst body.\n")
	write("b-second/SKILL.md", "---\nname: same\ndescription: Second.\n---\nSecond body.\n")
	write("has space/SKILL.md", "---\ndescription: Cannot run.\n---\n")

	got, err := Read(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []Skill{
		{Name: "bare"},
		{Name: "echo", Description: "Echo the arguments.", ArgumentHint: "<text>"},
		{Name: "explicit"},
		{Name: "folded", Description: "Fold these lines.", ArgumentHint: "[n]"},
		{Name: "quoted", Description: "Say: it."},
		{Name: "same", Description: "First."},
		{Name: "spaced", Description: "Spaced."},
		{Name: "unclosed"},
	}
	if !slices.Equal(got, want) {
		t.Errorf("Read gave\n%+v\nwant\n%+v", got, want)
	}

	entries, err := Scan(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	var metadata []Skill
	byName := make(map[string]Entry)
	for _, entry := range entries {
		metadata = append(metadata, entry.Skill)
		byName[entry.Name] = entry
	}
	if !slices.Equal(metadata, want) {
		t.Fatalf("user scan gave %+v, want %+v", metadata, want)
	}
	for _, c := range []struct {
		name, directory, arguments, body string
	}{
		{"echo", "full", "first line\nsecond line", "Echo first line\nsecond line.\n"},
		{"echo", "full", "", "Echo .\n"},
		{"bare", "bare", "extra text", "Just a body.\n\n\nextra text"},
		{"bare", "bare", "", "Just a body.\n"},
		{"same", "a-first", "", "First body.\n"},
		{"unclosed", "unclosed", "", "---\nname: other\ndescription: Never closed.\n"},
		{"explicit", "explicit", "", "User only.\n"},
	} {
		entry := byName[c.name]
		path := filepath.Join(dir, c.directory, "SKILL.md")
		want := "Run the installed Ox skill at `" + path + "` (directory `" + filepath.Dir(path) + "`):\n\n" + c.body
		if entry.Path != path || entry.Expand(c.arguments) != want {
			t.Errorf("%s (%q) expanded %q from %s, want %q from %s", c.name, c.arguments, entry.Expand(c.arguments), entry.Path, want, path)
		}
	}

	model, err := Scan(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	var modelNames []string
	for _, entry := range model {
		modelNames = append(modelNames, entry.Name)
	}
	if want := []string{"bare", "echo", "folded", "hidden", "quoted", "same", "spaced", "unclosed"}; !slices.Equal(modelNames, want) {
		t.Errorf("model-visible skills %v, want %v", modelNames, want)
	}

	for _, missing := range []string{filepath.Join(dir, "missing"), ""} {
		got, err := Read(missing)
		if err != nil || got == nil || len(got) != 0 {
			t.Errorf("Read(%q) gave %#v, %v; want an empty list", missing, got, err)
		}
	}
}
