package pi

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
)

// toolCall is the dialog Ox's extension opens for a call to tool with input.
func toolCall(id, tool, input string) string {
	request := fmt.Sprintf(`{"tool_name":%q,"tool_use_id":"t-%s","input":%s}`, tool, id, input)
	return fmt.Sprintf(`{"type":"extension_ui_request","id":%q,"method":"input","title":"ox:tool_call","placeholder":%q}`, id, request)
}

// allowed reports that the agent answered the dialog id allow, and fails
// unless that was its only write.
func (f *fixture) allowed(id string) bool {
	f.t.Helper()
	commands := f.written()
	switch {
	case len(commands) == 0:
		return false
	case len(commands) == 1 && commands[0].Type == "extension_ui_response" && commands[0].ID == id && commands[0].Value == `{"behavior":"allow"}`:
		return true
	}
	f.t.Fatalf("the agent wrote %+v", commands)
	return false
}

// asked reports that the dialog id became an approval.
func (f *fixture) asked(id string) bool {
	return slices.ContainsFunc(f.a.Snapshot().Approvals, func(a agent.Approval) bool { return a.RequestID == id })
}

// Only the configured server's catalog passes unprompted in Manual.
func TestApprovalRoutingUsesTheServersName(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) {
		o.Settings.PermissionMode = agent.Manual
		o.MCP.Name = "ox-test"
	})
	f.running()
	f.feed(toolCall("list", "mcp__ox-test__list_sessions", `{}`))
	if !f.allowed("list") {
		t.Error("Manual did not pass an Ox tool")
	}
	f.feed(toolCall("other", "mcp__ox__create_top_level_session", `{}`))
	if !f.asked("other") {
		t.Error("Manual did not ask about another server's tool")
	}
	f.feed(toolCall("top", "mcp__ox-test__create_top_level_session", `{"title":"T","message":"m"}`))
	if !f.allowed("top") {
		t.Error("Manual did not pass the configured server's tool")
	}
}

// Pi passes Ox tools and its native read-only tools in Manual.
func TestApprovalRouting(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) { o.Settings.PermissionMode = agent.Manual })
	f.running()
	for i, tool := range []string{"read", "grep", "find", "ls", "mcp__ox__list_sessions", "mcp__ox__shell", "mcp__ox__shell_process"} {
		id := fmt.Sprint(i)
		f.feed(toolCall(id, tool, `{}`))
		if !f.allowed(id) {
			t.Errorf("Manual did not run %s", tool)
		}
	}

	f = newFixture(t, func(o *agent.Options) { o.Settings.PermissionMode = agent.Auto })
	f.running()
	for _, c := range []struct{ tool, input string }{
		{"edit", `{"path":"x"}`},
		{"mcp__other__tool", `{"path":"x"}`},
		{"read", `{"path":"/etc/hosts"}`},
		{"write", `{"path":"file:///tmp/out.txt"}`},
	} {
		f.feed(toolCall(c.tool, c.tool, c.input))
		if !f.allowed(c.tool) {
			t.Errorf("Auto did not run %s %s", c.tool, c.input)
		}
	}
	for i, c := range []struct{ tool, input string }{
		{"read", `{"path":"~/.ssh/id_rsa"}`},
		{"read", `{"path":"@file:///work/%2Eenv#50%"}`},
		{"write", `{"path":"@/etc/hosts"}`},
		{"write", `{"path":"file:///outside/notes.txt"}`},
		{"edit", `{"path":"file:///tmp/a\\../../outside/notes.txt"}`},
		{"edit", `{"path":".git/config"}`},
		{"ls", `{"path":"~/.ssh"}`},
		{"find", `{"pattern":"**/.env"}`},
		{"grep", `{"pattern":"local","glob":"**/.env"}`},
	} {
		id := fmt.Sprint(i)
		f.feed(toolCall(id, c.tool, c.input))
		if f.allowed(id) || !f.asked(id) {
			t.Errorf("Auto did not ask about %s %s", c.tool, c.input)
		}
	}

	// After a move, Pi still resolves a relative path in its launch directory.
	f = newFixture(t, func(o *agent.Options) {
		o.Settings.PermissionMode = agent.Auto
		o.Workspace, o.Directory = "/launch", "/launch"
	})
	f.running()
	f.a.SetDirectory("/moved")
	f.feed(toolCall("relative", "edit", `{"path":"x"}`))
	if f.allowed("relative") || !f.asked("relative") {
		t.Error("Auto ran a relative edit in the launch directory after a move")
	}
	f.feed(toolCall("inside", "write", `{"path":"/moved/x"}`))
	if !f.allowed("inside") {
		t.Error("Auto did not run a write in the new directory")
	}
}

// AskUserQuestion asks in every mode, and an allow passes its updatedInput,
// which carries the answers, to the extension.
func TestQuestionsAsk(t *testing.T) {
	var f *fixture
	for _, mode := range []agent.PermissionMode{agent.Manual, agent.Auto, agent.YOLO} {
		f = newFixture(t, func(o *agent.Options) { o.Settings.PermissionMode = mode })
		f.running()
		f.feed(toolCall("q", "AskUserQuestion", `{"questions":[]}`))
		if !f.asked("q") {
			t.Errorf("%s did not ask AskUserQuestion", mode)
		}
		if c := f.written(); len(c) != 0 {
			t.Errorf("%s wrote %v", mode, types(c))
		}
	}
	f.kinds()
	if err := f.a.Approve("q", agent.Allow{UpdatedInput: json.RawMessage(`{"questions":[],"answers":{"Q?":"A"}}`)}); err != nil {
		t.Fatal(err)
	}
	if c := f.one("extension_ui_response"); c.Value != `{"behavior":"allow","updatedInput":{"questions":[],"answers":{"Q?":"A"}}}` {
		t.Errorf("the answer %+v", c)
	}
}

// Approve answers Pi's dialog with the user's answer, once. The last answer
// returns the session to running.
func TestApprove(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(toolCall("x", "bash", `{"command":"make"}`))
	f.kinds()
	if pending := f.a.Snapshot().Approvals; len(pending) != 1 || pending[0].ToolName != "bash" {
		t.Errorf("the snapshot's approvals %+v", pending)
	}
	if err := f.a.Approve("x", agent.Deny{Message: "not now"}); err != nil {
		t.Fatal(err)
	}
	c := f.one("extension_ui_response")
	if c.ID != "x" || c.Value != `{"behavior":"deny","message":"not now"}` {
		t.Errorf("the answer %+v", c)
	}
	f.wantKinds("approval_answered a", "state running a")
	if err := f.a.Approve("x", agent.Allow{}); !errors.Is(err, agent.ErrApprovalNotFound) {
		t.Errorf("a second answer: %v", err)
	}
}

// A dialog from the user's own extension is declined at once.
func TestForeignDialogsDeclined(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(`{"type":"extension_ui_request","id":"d","method":"confirm","title":"Clear session?","message":"All lost."}`)
	if c := f.one("extension_ui_response"); c.ID != "d" || !c.Cancelled {
		t.Errorf("the answer %+v", c)
	}
	f.feed(`{"type":"extension_ui_request","method":"notify","notifyType":"error","message":"Failed."}`)
	if len(f.errs) != 2 || f.errs[1].Error() != "pi extension: Failed." {
		t.Errorf("extension errors: %v", f.errs)
	}
	f.feed(`{"type":"extension_ui_request","id":"s","method":"setStatus","statusKey":"k","statusText":"x"}`)
	if c := f.written(); len(c) != 0 || len(f.a.Snapshot().Approvals) != 0 {
		t.Errorf("a status request wrote %v", types(c))
	}
}

// Approvals still pending are withdrawn when Pi's run settles and when Pi
// exits.
func TestApprovalsWithdrawn(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(toolCall("x", "bash", `{"command":"make"}`))
	f.kinds()
	f.feed(abortSettled)
	f.wantKinds("result a", "approval_cancelled a", "state idle a")
	f = newFixture(t, nil)
	f.running()
	f.feed(toolCall("x", "bash", `{"command":"make"}`))
	f.kinds()
	f.a.Handle(process.Exit{})
	f.wantKinds("approval_cancelled a", "exited a")
}
