package autocheck

import "github.com/kkestell/ox/internal/agent"

// Call is a tool call as Route sees it: its kind, and a shell call's command.
// oxd maps Ox tools to calls; each harness routes its native tools.
type Call struct {
	kind    kind
	command string
}

type kind int

const (
	approved kind = iota
	oxTool
	shell
	userQuestion
	other
)

var (
	// Approved is a call of a tool that runs without asking: one of Ox's
	// approved tools, or a harness's read-only tool.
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

// Route decides what happens to call in a session in mode, working in dir. A
// question asks in every mode. An approved call runs in every mode, and in
// YOLO every other call runs. Manual asks about every other call. Auto asks
// about an Ox tool, runs any other tool, and gives a shell command Check's
// verdict.
func Route(mode agent.PermissionMode, call Call, dir string) Verdict {
	switch {
	case call.kind == userQuestion:
		return Ask
	case call.kind == approved, mode == agent.YOLO:
		return Run
	case mode != agent.Auto, call.kind == oxTool:
		return Ask
	case call.kind == shell:
		return Check(call.command, dir).Verdict
	}
	return Run
}
