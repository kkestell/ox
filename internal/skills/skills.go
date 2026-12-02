// Package skills reads the user's skills directory and names each skill as
// Claude Code does when it loads the directory as the ox plugin's skills.
package skills

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

// Skill is one skill a user can run as /ox:<Name>.
type Skill struct {
	Name         string `json:"name"`
	Description  string `json:"description,omitempty"`
	ArgumentHint string `json:"argument_hint,omitempty"`
}

// invocableValues are the user-invocable values, in lower case, that keep a
// skill that sets the key on Claude's list.
var invocableValues = []string{"true", "yes", "on", "1"}

// Read lists the skills in dir, sorted by name. Each skill is a directory
// holding a SKILL.md. Its name is the frontmatter's name when that is nonblank
// and has no whitespace, and the directory's name otherwise; a skill whose
// name still has whitespace, or whose frontmatter sets user-invocable to
// anything but one of invocableValues, is left out. Where two directories
// give one name, the first by directory name stays. A missing dir holds no
// skills.
func Read(dir string) ([]Skill, error) {
	skills := []Skill{}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return skills, nil
	}
	if err != nil {
		return nil, err
	}
	named := make(map[string]bool)
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(dir, entry.Name(), "SKILL.md"))
		if err != nil {
			continue
		}
		fields := frontmatter(string(data))
		name := fields["name"]
		if name == "" || strings.ContainsFunc(name, unicode.IsSpace) {
			name = entry.Name()
		}
		if invocable, set := fields["user-invocable"]; set && !slices.Contains(invocableValues, strings.ToLower(invocable)) {
			continue
		}
		if strings.ContainsFunc(name, unicode.IsSpace) || named[name] {
			continue
		}
		named[name] = true
		skills = append(skills, Skill{Name: name, Description: fields["description"], ArgumentHint: fields["argument-hint"]})
	}
	slices.SortFunc(skills, func(a, b Skill) int { return strings.Compare(a.Name, b.Name) })
	return skills, nil
}

// frontmatter reads the keys of text's frontmatter: the lines between a
// leading --- line and the next --- line. A top-level "key: value" line sets
// a key; indented lines continue the previous value, joined with single
// spaces. A block scalar indicator starts the value empty, and a value
// wrapped in matching quotes is unwrapped. Text without a closing --- line
// has no frontmatter.
func frontmatter(text string) map[string]string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if len(lines) == 0 || strings.TrimRight(lines[0], " \t") != "---" {
		return nil
	}
	end := slices.IndexFunc(lines[1:], func(line string) bool { return strings.TrimRight(line, " \t") == "---" })
	if end < 0 {
		return nil
	}
	fields := make(map[string]string)
	var key string
	for _, line := range lines[1 : end+1] {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			if key != "" {
				fields[key] = strings.TrimSpace(fields[key] + " " + trimmed)
			}
			continue
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			key = ""
			continue
		}
		key = strings.TrimSpace(name)
		switch value = strings.TrimSpace(value); value {
		case ">", "|", ">-", "|-":
			value = ""
		default:
			value = unquote(value)
		}
		fields[key] = value
	}
	return fields
}

// unquote unwraps a value wrapped in matching double or single quotes.
func unquote(value string) string {
	if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
		return value[1 : len(value)-1]
	}
	return value
}
