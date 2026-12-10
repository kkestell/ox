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

// Ox's tools are named by the MCP server's name: an approved tool runs, one
// missing from Approved asks, and a tool of another server is another tool.
func TestApprovalRoutingUsesTheServersName(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) {
		o.Settings.PermissionMode = agent.Auto
		o.MCP.Name = "ox-test"
	})
	f.running()
	f.feed(toolCall("list", "mcp__ox-test__list_sessions", `{}`))
	if !f.allowed("list") {
		t.Error("Auto did not run an approved Ox tool")
	}
	f.feed(toolCall("other", "mcp__ox__create_top_level_session", `{}`))
	if !f.allowed("other") {
		t.Error("Auto did not run another server's tool")
	}
	f.feed(toolCall("top", "mcp__ox-test__create_top_level_session", `{"title":"T","message":"m"}`))
	if !f.asked("top") {
		t.Error("Auto did not ask about an Ox tool missing from Approved")
	}
}

// Ox's approved tools and Pi's read-only tools are approved, bash is a shell
// call, an Ox tool missing from Approved is an Ox tool that asks, and every
// other tool is another tool.
func TestApprovalRouting(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) { o.Settings.PermissionMode = agent.Manual })
	f.running()
	for i, tool := range []string{"read", "grep", "find", "ls", "mcp__ox__list_sessions"} {
		id := fmt.Sprint(i)
		f.feed(toolCall(id, tool, `{}`))
		if !f.allowed(id) {
			t.Errorf("Manual did not run %s", tool)
		}
	}

	f = newFixture(t, func(o *agent.Options) { o.Settings.PermissionMode = agent.Auto })
	f.running()
	for _, tool := range []string{"edit", "mcp__other__tool"} {
		f.feed(toolCall(tool, tool, `{"path":"x"}`))
		if !f.allowed(tool) {
			t.Errorf("Auto did not run %s", tool)
		}
	}
	f.feed(toolCall("top", "mcp__ox__create_top_level_session", `{"title":"T","message":"m"}`))
	if !f.asked("top") {
		t.Error("Auto did not ask about an Ox tool missing from Approved")
	}
	if f.a.Snapshot().State != agent.StateRequiresAction {
		t.Errorf("state %s while an approval waits", f.a.Snapshot().State)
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
