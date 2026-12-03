package claude

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// instructions is the text of the instruction files Claude loads for a
// session in dir, each under its path: the user's CLAUDE.md, then for each
// directory from / down to dir its CLAUDE.md, .claude/CLAUDE.md, and
// CLAUDE.local.md. When none of those exist on the path, Claude loads each
// directory's AGENTS.md instead. Imports are not followed, and a file that
// cannot be read is left out.
func instructions(dir string) string {
	config := os.Getenv("CLAUDE_CONFIG_DIR")
	if config == "" {
		home, _ := os.UserHomeDir()
		config = filepath.Join(home, ".claude")
	}
	var dirs []string
	for d := filepath.Clean(dir); ; d = filepath.Dir(d) {
		dirs = append([]string{d}, dirs...)
		if d == filepath.Dir(d) {
			break
		}
	}
	var b strings.Builder
	add := func(path string) bool {
		data, err := os.ReadFile(path)
		if err != nil {
			return false
		}
		fmt.Fprintf(&b, "Contents of %s:\n\n%s\n\n", path, data)
		return true
	}
	add(filepath.Join(config, "CLAUDE.md"))
	project := false
	for _, d := range dirs {
		for _, name := range []string{"CLAUDE.md", filepath.Join(".claude", "CLAUDE.md"), "CLAUDE.local.md"} {
			if add(filepath.Join(d, name)) {
				project = true
			}
		}
	}
	if !project {
		for _, d := range dirs {
			add(filepath.Join(d, "AGENTS.md"))
		}
	}
	return strings.TrimSpace(b.String())
}
