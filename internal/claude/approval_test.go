package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/autocheck/autochecktest"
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
	if pending := a.Snapshot().Approvals; len(pending) != 1 || !bytes.Equal(pending[0].Request, request) {
		t.Fatalf("the snapshot does not hold the approval's request: %+v", pending)
	}
	response := json.RawMessage(`{"behavior":"allow","updatedInput":{"number":9007199254740993},"extra":"preserved"}`)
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
	if wire.Type != "control_response" || wire.Response.Subtype != "success" || wire.Response.RequestID != "request" || !bytes.Equal(wire.Response.Response, response) {
		t.Fatalf("answer changed in transit: %s", input)
	}
	if err := a.Approve("request", response); !errors.Is(err, agent.ErrApprovalNotFound) {
		t.Fatalf("duplicate answer accepted: %v", err)
	}
}

// judgingAgent is a testAgent in mode, in a workspace whose AGENTS.md says
// "Commit nothing.", with model as its decision model and a recent history of
// one message and one action. It returns the errors the agent logs.
func judgingAgent(t *testing.T, mode agent.PermissionMode, model *autochecktest.Decisions) (*Agent, *bytes.Buffer, *recorder, *[]error) {
	t.Helper()
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	input, updates, errs := new(bytes.Buffer), new(recorder), new([]error)
	options := testOptions(updates)
	options.Workspace = t.TempDir()
	if err := os.WriteFile(filepath.Join(options.Workspace, "AGENTS.md"), []byte("Commit nothing."), 0o600); err != nil {
		t.Fatal(err)
	}
	options.Settings.PermissionMode = mode
	options.Recent = func(toolUseID string) ([]string, []string, error) {
		return []string{"clean the build"}, []string{"Bash: make build " + toolUseID}, nil
	}
	options.OnError = func(err error) { *errs = append(*errs, err) }
	a := newAgent(newWriter(input), make(chan agent.Event), make(chan struct{}), nil, options, model.Decider(), testKill)
	a.Handle(initialized)
	return a, input, updates, errs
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
	model := autochecktest.New(t, 0.99)
	a, input, updates, _ := judgingAgent(t, agent.YOLO, model)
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
	if len(model.Requests) != 0 {
		t.Fatal("the decision model was asked in yolo")
	}
}

// In auto, the agent answers each request Claude makes itself, echoing its
// input, except a question for the user, a shell command the rules send to the
// user, and a shell command the decision model scores risky or cannot judge,
// which reach the user as in manual.
func TestAutoApproval(t *testing.T) {
	model := autochecktest.New(t, 0.01)
	a, input, updates, errs := judgingAgent(t, agent.Auto, model)
	id := runPrompt(t, a, input, updates)
	for _, c := range []struct{ request, want string }{
		{`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls -la","number":9007199254740993}}`, `{"command":"ls -la","number":9007199254740993}`},
		{`{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"x"}}`, `{"file_path":"x"}`},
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
		`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"sudo ls"}}`,
		`{"subtype":"can_use_tool","tool_name":"Monitor","input":{"command":"sudo tail -f log"}}`,
		`{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]},"requires_user_interaction":true}`,
		// --allowedTools pre-approves the Ox tools that do not ask.
		`{"subtype":"can_use_tool","tool_name":"mcp__ox__create_top_level_session","input":{"title":"T","message":"m"}}`,
	} {
		state(t, a, "requires_action")
		output(t, a, `{"type":"control_request","request_id":"asks","request":`+request+`}`)
		if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
			t.Fatalf("%s did not wait for the user in auto: %+v, %s", request, *updates, input)
		}
		if err := a.Approve("asks", json.RawMessage(`{"behavior":"deny","message":"no"}`)); err != nil {
			t.Fatal(err)
		}
		state(t, a, "running")
		input.Reset()
		*updates = nil
	}
	if len(model.Requests) != 0 {
		t.Fatal("the decision model was asked about a command the rules decide")
	}

	judgedRequest := `{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf build","description":"Remove the build"},"tool_use_id":"toolu_rm"}`
	// A low score runs the command once the model's answer arrives.
	output(t, a, `{"type":"control_request","request_id":"low","request":`+judgedRequest+`}`)
	if len(*updates) != 0 || input.Len() != 0 {
		t.Fatalf("a judged command was answered or published before the model's answer: %+v, %s", *updates, input)
	}
	a.Handle(<-a.events)
	if behavior := answered(t, input, "low"); behavior != "allow" || len(*updates) != 0 {
		t.Fatalf("a command the model cleared was answered %s, with updates %+v", behavior, *updates)
	}
	s := model.Asked(t).State
	if s.Action != (autocheck.Action{Tool: "Bash", Command: "rm -rf build", Description: "Remove the build"}) || s.Dir != a.workspace ||
		!strings.Contains(s.Instructions, "Commit nothing.") || !slices.Equal(s.UserMessages, []string{"clean the build"}) ||
		!slices.Equal(s.RecentActions, []string{"Bash: make build toolu_rm"}) {
		t.Fatalf("the model was not shown the session's situation: %+v", s)
	}

	// A high score, or a model that fails, sends the command to the user.
	for name, set := range map[string]func(){
		"high score": func() { model.Score(0.9) },
		"failure":    func() { model.Fail(http.StatusInternalServerError) },
	} {
		set()
		output(t, a, `{"type":"control_request","request_id":"high","request":`+judgedRequest+`}`)
		a.Handle(<-a.events)
		if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
			t.Fatalf("a command with a %s did not wait for the user: %+v, %s", name, *updates, input)
		}
		if err := a.Approve("high", json.RawMessage(`{"behavior":"deny","message":"no"}`)); err != nil {
			t.Fatal(err)
		}
		state(t, a, "running")
		input.Reset()
		*updates = nil
	}
	if len(*errs) != 1 {
		t.Fatalf("the model's failure was not logged once: %v", *errs)
	}

	a, input, updates, _ = judgingAgent(t, agent.Manual, model)
	id = runPrompt(t, a, input, updates)
	output(t, a, `{"type":"control_request","request_id":"manual","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"x"}}}`)
	if !slices.Equal(kinds(*updates), []string{kind("state", id, "requires_action"), kind("approval", id, "")}) || input.Len() != 0 {
		t.Fatalf("a Write did not wait for the user in manual: %+v, %s", *updates, input)
	}
}

// A judged command that Claude withdraws, or whose turn ends, is neither
// answered nor published when the model's answer arrives.
func TestJudgmentWithdrawn(t *testing.T) {
	for _, event := range []string{"control_cancel_request", "idle"} {
		t.Run(event, func(t *testing.T) {
			model := autochecktest.New(t, 0)
			model.Hold()
			a, input, updates, _ := judgingAgent(t, agent.Auto, model)
			runPrompt(t, a, input, updates)
			output(t, a, `{"type":"control_request","request_id":"judged","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf build"}}}`)
			if event == "idle" {
				state(t, a, "idle")
			} else {
				output(t, a, `{"type":"control_cancel_request","request_id":"judged"}`)
			}
			a.Handle(<-a.events)
			if input.Len() != 0 || slices.ContainsFunc(*updates, func(u agent.Update) bool { return u.RequestID != "" || u.State == "requires_action" }) {
				t.Fatalf("a withdrawn judgment was answered or published: %+v, %s", *updates, input)
			}
		})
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
			if err := a.Approve("request", json.RawMessage(`{"behavior":"allow"}`)); !errors.Is(err, agent.ErrApprovalNotFound) || input.Len() != 0 {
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
	if err := a.Approve("background", json.RawMessage(`{"behavior":"allow"}`)); err != nil {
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
	if err := a.Approve("scheduled", json.RawMessage(`{"behavior":"allow"}`)); err != nil {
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
	if err := a.Approve("request", json.RawMessage(`{"behavior":"allow"}`)); err == nil {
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
