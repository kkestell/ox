package engine

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

// instructions is the system message of a request sent at now: Ur's role,
// when Ur is Ox session oxSession, that and sessionInstructions, which tell
// how to reach the other sessions, Ox's style, the environment, and the
// contents of workspace's AGENTS.md when it has one. An empty oxSession means
// Ur has no Ox tools.
func instructions(workspace, oxSession, sessionInstructions string, now time.Time) (string, error) {
	var b strings.Builder
	b.WriteString("You are Ur, a coding agent running inside Ox. The user talks to you through Ox. " +
		"You work in the user's workspace through the `shell` tool: " +
		"read, search, edit, build, and test with shell commands, and check your work by running it. " +
		"Look at an image file, such as a screenshot, with the `view_image` tool.\n\n")
	if oxSession != "" {
		b.WriteString("You are Ox session `" + oxSession + "`. " + sessionInstructions + "\n\n")
	}
	b.WriteString(agent.Style + "\n\n")
	b.WriteString("Workspace: " + workspace + "\n")
	b.WriteString("OS: " + runtime.GOOS + "/" + runtime.GOARCH + "\n")
	b.WriteString("Shell: bash\n")
	b.WriteString("Date: " + now.Format("2006-01-02, Monday") + "\n\n")
	b.WriteString("A directory may hold an `AGENTS.md` with instructions for the files beneath it; " +
		"read it before changing files there.")
	agents, err := readAgents(workspace)
	if err != nil || agents == "" {
		return b.String(), err
	}
	b.WriteString("\n\nInstructions from the workspace's `AGENTS.md`:\n\n")
	b.WriteString(agents)
	return b.String(), nil
}

// readAgents returns the contents of workspace's AGENTS.md, or "" when it has
// none.
func readAgents(workspace string) (string, error) {
	agents, err := os.ReadFile(filepath.Join(workspace, "AGENTS.md"))
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	return string(agents), err
}
