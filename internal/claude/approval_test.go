package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
)

func TestApprovalRouting(t *testing.T) {
	a, input, updates, id := promptingAgent(t)
	request := json.RawMessage(`{"subtype":"can_use_tool","tool_name":"Example","input":{"number":9007199254740993},"permission_suggestions":[],"extra":"preserved"}`)
	// Claude's requires_action is the agent's to report, with the approval.
	state(t, a, "requires_action")
	if len(*updates) != 0 {
		t.Fatalf("Claude's requires_action was published: %+v", *updates)
	}
	output(t, a, `{"type":"control_request","request_id":"request","request":`+string(request)+`}`)
	if approvals := ofType(*updates, "approval"); !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || !bytes.Equal(approvals[0].Request, request) {
		t.Fatalf("approval did not reach the prompt client intact: %+v", *updates)
	}
	*updates = nil
	if pending := a.Snapshot().Approvals; len(pending) != 1 || !bytes.Equal(pending[0].Request, request) || pending[0].ToolName != "Example" {
		t.Fatalf("the snapshot does not hold the approval's request and tool: %+v", pending)
	}
	if err := a.Approve("request", agent.Allow{}); !errors.Is(err, agent.ErrApprovalInputRequired) || input.Len() != 0 || len(*updates) != 0 {
		t.Fatalf("allow without input: %v, wrote %s, published %+v", err, input, *updates)
	}
	response := agent.Allow{UpdatedInput: json.RawMessage(`{"number":9007199254740993}`)}
	if err := a.Approve("request", response); err != nil {
		t.Fatal(err)
	}
	if answers := ofType(*updates, "approval_answered"); !slices.Equal(kinds(*updates), []string{kind("approval_answered", id, "")}) || answers[0].RequestID != "request" {
		t.Fatalf("answer was not announced: %+v", *updates)
	}
	var wire struct {
		Type     string `json:"type"`
		Response struct {
			Subtype   string          `json:"subtype"`
			RequestID string          `json:"request_id"`
			Response  json.RawMessage `json:"response"`
		} `json:"response"`
	}
	if err := json.Unmarshal(input.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	if wire.Type != "control_response" || wire.Response.Subtype != "success" || wire.Response.RequestID != "request" || string(wire.Response.Response) != `{"behavior":"allow","updatedInput":{"number":9007199254740993}}` {
		t.Fatalf("answer changed in transit: %s", input)
	}
	if err := a.Approve("request", response); !errors.Is(err, agent.ErrApprovalNotFound) {
		t.Fatalf("duplicate answer accepted: %v", err)
	}
}

// answered returns the behavior of the answer written to input, and empties
// it.
func answered(t *testing.T, input *bytes.Buffer, requestID string) string {
	t.Helper()
	var wire struct {
		Response struct {
			RequestID string `json:"request_id"`
			Response  struct {
				Behavior string `json:"behavior"`
			} `json:"response"`
		} `json:"response"`
	}
	if err := json.Unmarshal(input.Bytes(), &wire); err != nil || wire.Response.RequestID != requestID {
		t.Fatalf("no answer to %s: %s", requestID, input)
	}
	input.Reset()
	return wire.Response.Response.Behavior
}

// In yolo, the agent answers each request Claude makes itself, echoing its
// input, without the rules or the decision model, except a question for the
// user, which reaches the user as in manual.
func TestYOLOApproval(t *testing.T) {
	a, input, updates := testAgent()
	a.settings.PermissionMode = agent.YOLO
	id := runPrompt(t, a, input, updates)
	request := `{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"sudo ls"}}`
	state(t, a, "requires_action")
	output(t, a, `{"type":"control_request","request_id":"yolo","request":`+request+`}`)
	state(t, a, "running")
	if len(*updates) != 0 || len(a.Snapshot().Approvals) != 0 {
		t.Fatalf("a yolo request was published: %+v", *updates)
	}
	if behavior := answered(t, input, "yolo"); behavior != "allow" {
		t.Fatalf("a yolo request was answered %s", behavior)
	}
	question := `{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]},"requires_user_interaction":true}`
	state(t, a, "requires_action")
	output(t, a, `{"type":"control_request","request_id":"asks","request":`+question+`}`)
	if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
		t.Fatalf("a question did not wait for the user in yolo: %+v, %s", *updates, input)
	}
}

// In Auto, Claude's requests run unless Auto's file policy or a question
// leaves the decision to the user.
func TestAutoApproval(t *testing.T) {
	a, input, updates := testAgent()
	a.settings.PermissionMode = agent.Auto
	a.directory = "/work"
	runPrompt(t, a, input, updates)
	for _, c := range []struct{ request, want string }{
		{`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls -la","number":9007199254740993}}`, `{"command":"ls -la","number":9007199254740993}`},
		{`{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"/work/x"}}`, `{"file_path":"/work/x"}`},
		{`{"subtype":"can_use_tool","tool_name":"Read","input":{"file_path":"/etc/hosts"}}`, `{"file_path":"/etc/hosts"}`},
		{`{"subtype":"can_use_tool","tool_name":"NotebookEdit","input":{"notebook_path":"x.ipynb"}}`, `{"notebook_path":"x.ipynb"}`},
		{`{"subtype":"can_use_tool","tool_name":"Example","input":"not an object"}`, `{}`},
	} {
		request := c.request
		state(t, a, "requires_action")
		output(t, a, `{"type":"control_request","request_id":"auto","request":`+request+`}`)
		state(t, a, "running")
		if len(*updates) != 0 || len(a.Snapshot().Approvals) != 0 {
			t.Fatalf("an auto-approved request was published: %s: %+v", request, *updates)
		}
		var wire struct {
			Response struct {
				RequestID string `json:"request_id"`
				Response  struct {
					Behavior     string          `json:"behavior"`
					UpdatedInput json.RawMessage `json:"updatedInput"`
				} `json:"response"`
			} `json:"response"`
		}
		if err := json.Unmarshal(input.Bytes(), &wire); err != nil {
			t.Fatalf("%s: %s: %v", request, input, err)
		}
		if wire.Response.RequestID != "auto" || wire.Response.Response.Behavior != "allow" || string(wire.Response.Response.UpdatedInput) != c.want {
			t.Fatalf("%s was answered %s", request, input)
		}
		input.Reset()
	}
	for _, request := range []string{
		`{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"/etc/hosts"}}`,
		`{"subtype":"can_use_tool","tool_name":"Read","input":{"file_path":"/Users/u/.ssh/id_rsa"}}`,
		`{"subtype":"can_use_tool","tool_name":"Glob","input":{"pattern":"**/.env"}}`,
		`{"subtype":"can_use_tool","tool_name":"Grep","input":{"pattern":"local","glob":"**/.env"}}`,
		`{"subtype":"can_use_tool","tool_name":"Edit","input":{"file_path":".git/config"}}`,
		`{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]},"requires_user_interaction":true}`,
	} {
		a, input, updates := testAgent()
		a.settings.PermissionMode = agent.Auto
		a.directory = "/work"
		id := runPrompt(t, a, input, updates)
		state(t, a, "requires_action")
		output(t, a, `{"type":"control_request","request_id":"asks","request":`+request+`}`)
		if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
			t.Errorf("%s did not wait for the user in auto: %+v, %s", request, *updates, input)
		}
	}

	moved, input, updates := testAgent()
	moved.settings.PermissionMode = agent.Auto
	moved.directory = "/work"
	moved.SetDirectory("/other")
	id := runPrompt(t, moved, input, updates)
	state(t, moved, "requires_action")
	output(t, moved, `{"type":"control_request","request_id":"asks","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"/work/x"}}}`)
	if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
		t.Errorf("a write to the old directory did not wait for the user after a move: %+v, %s", *updates, input)
	}
}

func TestApprovalCancellation(t *testing.T) {
	for _, event := range []string{"control_cancel_request", "idle", "exit"} {
		t.Run(event, func(t *testing.T) {
			a, input, updates, id := promptingAgent(t)
			output(t, a, `{"type":"control_request","request_id":"request","request":{"subtype":"can_use_tool"}}`)
			switch event {
			case "idle":
				state(t, a, "idle")
			case "exit":
				a.Handle(process.Exit{})
			default:
				output(t, a, `{"type":"control_cancel_request","request_id":"request"}`)
			}
			got, withdrawn := kinds(*updates), ofType(*updates, "approval_cancelled")
			if len(got) < 3 || got[2] != kind("approval_cancelled", id, "") || len(withdrawn) != 1 || withdrawn[0].RequestID != "request" {
				t.Fatalf("approval not withdrawn before the terminal update: %+v", *updates)
			}
			if err := a.Approve("request", agent.Allow{}); !errors.Is(err, agent.ErrApprovalNotFound) || input.Len() != 0 {
				t.Fatalf("late answer accepted: %v, %s", err, input)
			}
		})
	}
}

func TestApprovalSurvivesResult(t *testing.T) {
	a, input, updates, _ := promptingAgent(t)
	output(t, a, `{"type":"control_request","request_id":"background","request":{"subtype":"can_use_tool"}}`)
	output(t, a, `{"type":"result","subtype":"success","result":"Background agent launched"}`)
	if pending := a.Snapshot().Approvals; len(pending) != 1 || pending[0].RequestID != "background" {
		t.Fatalf("result withdrew a background approval: %+v", *updates)
	}
	if err := a.Approve("background", agent.Allow{UpdatedInput: json.RawMessage(`{}`)}); err != nil {
		t.Fatalf("background approval could not be answered after a result: %v", err)
	}
	var wire struct {
		Response struct {
			RequestID string `json:"request_id"`
		} `json:"response"`
	}
	if err := json.Unmarshal(input.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	if wire.Response.RequestID != "background" {
		t.Fatalf("background approval was not forwarded: %s", input)
	}
}

func TestApprovalWithoutPrompt(t *testing.T) {
	a, input, updates := testAgent()
	output(t, a, `{"type":"control_request","request_id":"scheduled","request":{"subtype":"can_use_tool"}}`)
	if !slices.Equal(kinds(*updates), []string{kind("state", "", "requires_action"), kind("approval", "", "")}) {
		t.Fatalf("approval in a turn Claude started was not published: %+v", *updates)
	}
	if a.Parkable() {
		t.Fatal("a pending approval left the agent parkable")
	}
	if err := a.Approve("scheduled", agent.Deny{}); err != nil {
		t.Fatalf("approval in a turn Claude started could not be answered: %v", err)
	}
	if !bytes.Contains(input.Bytes(), []byte(`"request_id":"scheduled"`)) {
		t.Fatalf("answer was not forwarded: %s", input)
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("broken pipe") }

// A failed answer leaves the approval pending, so the exit that follows a
// broken pipe withdraws it from every client.
func TestFailedAnswerLeavesApprovalPending(t *testing.T) {
	a, updates := agentWriting(failingWriter{}, make(chan agent.Event), nil)
	output(t, a, `{"type":"control_request","request_id":"request","request":{"subtype":"can_use_tool"}}`)
	if err := a.Approve("request", agent.Allow{UpdatedInput: json.RawMessage(`{}`)}); err == nil {
		t.Fatal("a failed write was reported as answered")
	}
	if len(a.Snapshot().Approvals) != 1 {
		t.Fatalf("a failed answer removed the approval: %+v", a.Snapshot())
	}
	*updates = nil
	a.Handle(process.Exit{Err: errors.New("signal: broken pipe")})
	got, withdrawn := kinds(*updates), ofType(*updates, "approval_cancelled")
	if len(got) == 0 || got[0] != kind("approval_cancelled", "", "") || len(withdrawn) != 1 || withdrawn[0].RequestID != "request" {
		t.Fatalf("exit did not withdraw the approval: %+v", *updates)
	}
}
