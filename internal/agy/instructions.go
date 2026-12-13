package agy

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kkestell/ox/internal/agent"
)

// instructions is the text of the instruction files agy loads for a session
// in dir, each under its path. A file that cannot be read is left out.
func instructions(dir string) string {
	var b strings.Builder
	add := func(path string, rule bool) {
		data, err := os.ReadFile(path)
		if err != nil || rule && !alwaysOn(string(data)) {
			return
		}
		fmt.Fprintf(&b, "Contents of %s:\n\n%s\n\n", path, data)
	}
	files := func(d string) {
		add(filepath.Join(d, "AGENTS.md"), false)
		add(filepath.Join(d, "GEMINI.md"), false)
	}
	rules := func(d string) {
		entries, _ := os.ReadDir(d)
		for _, entry := range entries {
			if strings.HasSuffix(entry.Name(), ".md") {
				add(filepath.Join(d, entry.Name()), true)
			}
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		files(filepath.Join(home, ".gemini"))
		rules(filepath.Join(home, ".gemini", "config", "rules"))
	}
	dirs := agent.Ancestors(dir)
	root := len(dirs) - 1
	for i, d := range dirs {
		if _, err := os.Lstat(filepath.Join(d, ".git")); err == nil {
			root = i
		}
	}
	for _, d := range dirs[root:] {
		files(d)
		files(filepath.Join(d, ".agents"))
		rules(filepath.Join(d, ".agents", "rules"))
	}
	return strings.TrimSpace(b.String())
}

func alwaysOn(text string) bool {
	first, rest, _ := strings.Cut(text, "\n")
	if strings.TrimSuffix(first, "\r") != "---" {
		return false
	}
	found := false
	for line := range strings.Lines(rest) {
		switch strings.TrimSpace(line) {
		case "---":
			return found
		case "trigger: always_on":
			found = true
		}
	}
	return false
}
