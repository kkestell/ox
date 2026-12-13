// Package skills reads Ox's installed skill directory.
package skills

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

// Skill is metadata for an installed skill.
type Skill struct {
	Name         string `json:"name"`
	Description  string `json:"description,omitempty"`
	ArgumentHint string `json:"argument_hint,omitempty"`
}

// invocableValues are the user-invocable values, in lower case, that keep a
// skill that sets the key on Claude's list.
var invocableValues = []string{"true", "yes", "on", "1"}

// Entry retains the exact file selected by the catalog scan.
type Entry struct {
	Skill
	Path string
	body string
}

// Expand builds model input from the selected file, not from the slash name.
func (s Entry) Expand(arguments string) string {
	body := s.body
	if strings.Contains(body, "$ARGUMENTS") {
		body = strings.ReplaceAll(body, "$ARGUMENTS", arguments)
	} else if arguments != "" {
		body += "\n\n" + arguments
	}
	return "Run the installed Ox skill at `" + s.Path + "` (directory `" + filepath.Dir(s.Path) + "`):\n\n" + body
}

// Prompt lists the installed skills to append to a harness's instructions.
func Prompt(catalog []Entry) string {
	if len(catalog) == 0 {
		return ""
	}
	var prompt strings.Builder
	prompt.WriteString("\n\nUse these installed Ox skill files for Ox workflows, including delegated requests. Read the selected file before following its instructions:\n")
	for _, entry := range catalog {
		fmt.Fprintf(&prompt, "- %s: %s (%s)\n", entry.Name, entry.Description, entry.Path)
	}
	return prompt.String()
}

// Read lists user-invocable skills, sorted by name.
func Read(dir string) ([]Skill, error) {
	entries, err := Scan(dir, false)
	if err != nil {
		return nil, err
	}
	list := make([]Skill, 0, len(entries))
	for _, entry := range entries {
		list = append(list, entry.Skill)
	}
	return list, nil
}

// Scan selects either model-visible or user-invocable skills. The first
// eligible directory by name wins a collision. A missing dir holds no skills.
func Scan(dir string, model bool) ([]Entry, error) {
	skills := []Entry{}
	if dir == "" {
		return skills, nil
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return skills, nil
	}
	if err != nil {
		return nil, err
	}
	named := make(map[string]bool)
	for _, entry := range entries {
		path := filepath.Join(dir, entry.Name(), "SKILL.md")
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		fields, body := frontmatter(string(data))
		name := fields["name"]
		if name == "" || strings.ContainsFunc(name, unicode.IsSpace) {
			name = entry.Name()
		}
		if model {
			if slices.Contains(invocableValues, strings.ToLower(fields["disable-model-invocation"])) {
				continue
			}
		} else if invocable, set := fields["user-invocable"]; set && !slices.Contains(invocableValues, strings.ToLower(invocable)) {
			continue
		}
		if strings.ContainsFunc(name, unicode.IsSpace) || named[name] {
			continue
		}
		named[name] = true
		skills = append(skills, Entry{Name: name, Description: fields["description"], ArgumentHint: fields["argument-hint"], Path: path, body: body})
	}
	slices.SortFunc(skills, func(a, b Entry) int { return strings.Compare(a.Name, b.Name) })
	return skills, nil
}

// frontmatter reads the keys of text's frontmatter: the lines between a
// leading --- line and the next --- line. A top-level "key: value" line sets
// a key; indented lines continue the previous value, joined with single
// spaces. A block scalar indicator starts the value empty, and a value
// wrapped in matching quotes is unwrapped. Text without a closing --- line
// has no frontmatter.
func frontmatter(text string) (map[string]string, string) {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if strings.TrimRight(lines[0], " \t") != "---" {
		return nil, text
	}
	end := slices.IndexFunc(lines[1:], func(line string) bool { return strings.TrimRight(line, " \t") == "---" })
	if end < 0 {
		return nil, text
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
	return fields, strings.Join(lines[end+2:], "\n")
}

// unquote unwraps a value wrapped in matching double or single quotes.
func unquote(value string) string {
	if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
		return value[1 : len(value)-1]
	}
	return value
}
