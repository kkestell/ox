package autocheck

import (
	"strings"

	"github.com/kkestell/ox/internal/agent"
)

// Call is a tool call as Route sees it: its kind, a shell command, or a
// native file target. oxd maps Ox tools to calls; each harness routes its
// native tools.
type Call struct {
	kind          kind
	command       string
	path, pattern string
}

type kind int

const (
	approved kind = iota
	oxTool
	shell
	fileRead
	fileReadOnly
	fileWrite
	userQuestion
	other
)

var (
	// Approved is a call of one of Ox's tools that runs without asking.
	Approved = Call{kind: approved}
	// OxTool is a call of one of Ox's tools that asks.
	OxTool = Call{kind: oxTool}
	// Question is a call that asks the user a question, which only the user
	// answers.
	Question = Call{kind: userQuestion}
	// Other is a call of any other tool.
	Other = Call{kind: other}
)

// Shell is a call that runs command in a shell.
func Shell(command string) Call {
	return Call{kind: shell, command: command}
}

// Read is a native call the harness asks about that reads the file at path
// or lists or searches the directory at path (the working directory when
// empty). A glob pattern can restrict the names it matches.
func Read(path, pattern string) Call {
	return Call{kind: fileRead, path: path, pattern: pattern}
}

// ReadOnly is Read for a harness whose read-only tools run without asking in
// Manual.
func ReadOnly(path, pattern string) Call {
	return Call{kind: fileReadOnly, path: path, pattern: pattern}
}

// Write is a native call that creates, edits, or overwrites the file at path.
func Write(path string) Call {
	return Call{kind: fileWrite, path: path}
}

// From resolves a native file call's relative or empty path against cwd, the
// directory the harness's process runs in. A session that moved works in
// another directory, which Route checks the resolved path against.
func (c Call) From(cwd string) Call {
	switch {
	case cwd == "", c.kind != fileRead && c.kind != fileReadOnly && c.kind != fileWrite:
	case c.path == "" && c.kind != fileWrite:
		c.path = cwd
	case c.path != "" && !strings.HasPrefix(c.path, "~"):
		c.path = absolute(c.path, cwd)
	}
	return c
}

// Route decides what happens to call in a session in mode, working in dir. A
// question asks in every mode. Approved calls run in every mode. YOLO runs
// the rest; Manual asks about the rest except ReadOnly calls. Auto asks about
// Ox tools that are not approved, uses Check for shell commands and checkFile
// for native file calls, and runs other calls.
func Route(mode agent.PermissionMode, call Call, dir string) Verdict {
	switch {
	case call.kind == userQuestion:
		return Ask
	case call.kind == approved, mode == agent.YOLO, mode == agent.Manual && call.kind == fileReadOnly:
		return Run
	case mode != agent.Auto, call.kind == oxTool:
		return Ask
	case call.kind == shell:
		return Check(call.command, dir).Verdict
	case call.kind == fileRead, call.kind == fileReadOnly, call.kind == fileWrite:
		return checkFile(call, dir)
	}
	return Run
}
