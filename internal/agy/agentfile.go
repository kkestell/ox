package agy

import (
	"os"
	"path/filepath"
)

const agentFile = `---
name: ` + agentName + `
description: Ox session.
mainAgent: true
subagent: false
tools:
  - read_file
  - write_file
  - edit_file
  - search_web
---
`

// WriteAgent replaces the custom agent by rename, so a session starting
// meanwhile reads either the old file or the new one.
func WriteAgent(dir string) error {
	agents := filepath.Join(dir, ".agents", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(agents, ".ox-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(agentFile); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(agents, agentName+".md"))
}
