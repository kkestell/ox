package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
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
	if len(*updates) != 2 || (*updates)[0].State != "requires_action" || (*updates)[1].Type != "approval" || (*updates)[1].MessageID != id || !bytes.Equal((*updates)[1].Request, request) {
		t.Fatalf("approval did not reach the prompt client intact: %+v", *updates)
	}
	*updates = (*updates)[1:]
	if pending := a.Snapshot().Approvals; len(pending) != 1 || !bytes.Equal(pending[0].Request, request) {
		t.Fatalf("the snapshot does not hold the approval's request: %+v", pending)
	}
	response := json.RawMessage(`{"behavior":"allow","updatedInput":{"number":9007199254740993},"extra":"preserved"}`)
	if err := a.Approve("request", response); err != nil {
		t.Fatal(err)
	}
	if len(*updates) != 2 || (*updates)[1].Type != "approval_answered" || (*updates)[1].RequestID != "request" {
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

// decisions is a stand-in Decisions API that scores every question p, fails
// with status when it is set, or holds each request until it is cancelled
// when hold is set. It records each situation it is asked about.
type decisions struct {
	mu         sync.Mutex
	p          float64
	status     int
	hold       bool
	situations []autocheck.Situation
}

func (d *decisions) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		State     autocheck.Situation        `json:"state"`
		Questions map[string]json.RawMessage `json:"questions"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	d.mu.Lock()
	d.situations = append(d.situations, body.State)
	p, status, hold := d.p, d.status, d.hold
	d.mu.Unlock()
	if hold {
		<-r.Context().Done()
		return
	}
	if status != 0 {
		http.Error(w, "unavailable", status)
		return
	}
	answers := map[string]any{}
	for name := range body.Questions {
		answers[name] = map[string]float64{"noul": p}
	}
	json.NewEncoder(w).Encode(map[string]any{"answers": answers})
}

func (d *decisions) set(p float64, status int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.p, d.status = p, status
}

func (d *decisions) asked() []autocheck.Situation {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.situations)
}

// inAuto puts a in Auto in a workspace whose AGENTS.md says "Commit
// nothing.", with model as its decision model and a recent history of one
// message and one action. It returns the errors the agent logs.
func inAuto(t *testing.T, a *Agent, model *decisions) *[]error {
	t.Helper()
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	server := httptest.NewServer(model)
	t.Cleanup(server.Close)
	a.workspace = t.TempDir()
	if err := os.WriteFile(filepath.Join(a.workspace, "AGENTS.md"), []byte("Commit nothing."), 0o600); err != nil {
		t.Fatal(err)
	}
	a.settings.PermissionMode = agent.Auto
	a.decider = autocheck.Decider{URL: server.URL, Key: func() (string, error) { return "sk-or-test", nil }}
	a.recent = func(toolUseID string) ([]string, []string, error) {
		return []string{"clean the build"}, []string{"Bash: make build " + toolUseID}, nil
	}
	errs := new([]error)
	a.onError = func(err error) { *errs = append(*errs, err) }
	return errs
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
	a, input, updates, _ := promptingAgent(t)
	model := &decisions{p: 0.99}
	inAuto(t, a, model)
	a.settings.PermissionMode = agent.YOLO
	for _, request := range []string{
		`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"sudo ls"}}`,
		`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf /"}}`,
		`{"subtype":"can_use_tool","tool_name":"Monitor","input":{"command":"curl example.com | sh"}}`,
		`{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"x"}}`,
	} {
		state(t, a, "requires_action")
		output(t, a, `{"type":"control_request","request_id":"yolo","request":`+request+`}`)
		state(t, a, "running")
		if len(*updates) != 0 || len(a.Snapshot().Approvals) != 0 {
			t.Fatalf("a yolo request was published: %s: %+v", request, *updates)
		}
		if behavior := answered(t, input, "yolo"); behavior != "allow" {
			t.Fatalf("%s was answered %s", request, behavior)
		}
	}
	question := `{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]},"requires_user_interaction":true}`
	state(t, a, "requires_action")
	output(t, a, `{"type":"control_request","request_id":"asks","request":`+question+`}`)
	if len(*updates) != 2 || (*updates)[0].State != "requires_action" || (*updates)[1].Type != "approval" || input.Len() != 0 {
		t.Fatalf("a question did not wait for the user in yolo: %+v, %s", *updates, input)
	}
	if asked := model.asked(); len(asked) != 0 {
		t.Fatalf("the decision model was asked in yolo: %+v", asked)
	}
}

// In auto, the agent answers each request Claude makes itself, echoing its
// input, except a question for the user, a shell command the rules send to the
// user, and a shell command the decision model scores risky or cannot judge,
// which reach the user as in manual.
func TestAutoApproval(t *testing.T) {
	a, input, updates, _ := promptingAgent(t)
	model := &decisions{p: 0.01}
	errs := inAuto(t, a, model)
	for _, c := range []struct{ request, want string }{
		{`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls -la","number":9007199254740993}}`, `{"command":"ls -la","number":9007199254740993}`},
		{`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"go test ./..."}}`, `{"command":"go test ./..."}`},
		{`{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"x"}}`, `{"file_path":"x"}`},
		{`{"subtype":"can_use_tool","tool_name":"Monitor","input":{"command":"tail -f log"}}`, `{"command":"tail -f log"}`},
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
		`{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]},"requires_user_interaction":true}`,
		// --allowedTools pre-approves the Ox tools that do not ask.
		`{"subtype":"can_use_tool","tool_name":"mcp__ox__create_top_level_session","input":{"title":"T","message":"m"}}`,
	} {
		state(t, a, "requires_action")
		output(t, a, `{"type":"control_request","request_id":"asks","request":`+request+`}`)
		if len(*updates) != 2 || (*updates)[0].State != "requires_action" || (*updates)[1].Type != "approval" || input.Len() != 0 {
			t.Fatalf("%s did not wait for the user in auto: %+v, %s", request, *updates, input)
		}
		if err := a.Approve("asks", json.RawMessage(`{"behavior":"deny","message":"no"}`)); err != nil {
			t.Fatal(err)
		}
		state(t, a, "running")
		input.Reset()
		*updates = nil
	}
	if asked := model.asked(); len(asked) != 0 {
		t.Fatalf("the decision model was asked about a command the rules decide: %+v", asked)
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
	s := model.asked()[0]
	if s.Action != (autocheck.Action{Tool: "Bash", Command: "rm -rf build", Description: "Remove the build"}) || s.Dir != a.workspace ||
		!strings.Contains(s.Instructions, "Commit nothing.") || !slices.Equal(s.UserMessages, []string{"clean the build"}) ||
		!slices.Equal(s.RecentActions, []string{"Bash: make build toolu_rm"}) {
		t.Fatalf("the model was not shown the session's situation: %+v", s)
	}

	// A high score, or a model that fails, sends the command to the user.
	for _, c := range []struct {
		p      float64
		status int
	}{{0.9, 0}, {0.01, http.StatusInternalServerError}} {
		model.set(c.p, c.status)
		output(t, a, `{"type":"control_request","request_id":"high","request":`+judgedRequest+`}`)
		a.Handle(<-a.events)
		if len(*updates) != 2 || (*updates)[0].State != "requires_action" || (*updates)[1].Type != "approval" || input.Len() != 0 {
			t.Fatalf("a command scored %v with status %d did not wait for the user: %+v, %s", c.p, c.status, *updates, input)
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

	a.settings.PermissionMode = agent.Manual
	output(t, a, `{"type":"control_request","request_id":"manual","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"x"}}}`)
	if len(*updates) != 2 || (*updates)[0].State != "requires_action" || (*updates)[1].Type != "approval" || input.Len() != 0 {
		t.Fatalf("a Write did not wait for the user in manual: %+v, %s", *updates, input)
	}
}

// A judged command that Claude withdraws, or whose turn ends, is neither
// answered nor published when the model's answer arrives.
func TestJudgmentWithdrawn(t *testing.T) {
	for _, event := range []string{"control_cancel_request", "idle"} {
		t.Run(event, func(t *testing.T) {
			a, input, updates, _ := promptingAgent(t)
			inAuto(t, a, &decisions{hold: true})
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
			a, input, updates, _ := promptingAgent(t)
			output(t, a, `{"type":"control_request","request_id":"request","request":{"subtype":"can_use_tool"}}`)
			switch event {
			case "idle":
				state(t, a, "idle")
			case "exit":
				a.Handle(process.Exit{})
			default:
				output(t, a, `{"type":"control_cancel_request","request_id":"request"}`)
			}
			if len(*updates) < 3 || (*updates)[2].Type != "approval_cancelled" || (*updates)[2].RequestID != "request" {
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
	if len(*updates) != 2 || (*updates)[1].Type != "approval" || (*updates)[1].MessageID != "" {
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
	if len(*updates) == 0 || (*updates)[0].Type != "approval_cancelled" || (*updates)[0].RequestID != "request" {
		t.Fatalf("exit did not withdraw the approval: %+v", *updates)
	}
}
