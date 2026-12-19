package acp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/process"
)

type fixture struct {
	t          *testing.T
	a          *Agent
	stdin      bytes.Buffer
	updates    []agent.Update
	tokens     []string
	configured []agent.Settings
	errs       []error
	terminated bool
}

func newFixture(t *testing.T, resume string) *fixture {
	t.Helper()
	f := &fixture{t: t}
	ext := Extensions{
		Name: "prog", Meta: map[string]any{"marker": true},
		LostConversation: func(e jsonrpc.Error) bool { return e.Message == "gone" },
		Tool:             func(c ToolCall) (string, json.RawMessage) { return c.Name, c.RawInput },
		Native: func(name string, input json.RawMessage) autocheck.Call {
			if name == "write" {
				f.wantJSON(input, `{"file":"/outside/abc"}`)
				return autocheck.Write("/outside/abc")
			}
			return autocheck.Other
		},
		OxTool: func(c ToolCall) bool { return c.Name == "ours" },
	}
	options := agent.Options{
		Workspace: "/work", Directory: "/work", Resume: resume,
		Settings:     agent.Settings{Model: "m", Effort: "low", PermissionMode: agent.Manual},
		MCP:          agent.MCPServer{Name: "ox", Command: "/bin/forward", Env: map[string]string{"Z": "last", "A": "first"}},
		OnUpdate:     func(u agent.Update) { u.Time = time.Time{}; f.updates = append(f.updates, u) },
		OnResumable:  func(s string) { f.tokens = append(f.tokens, s) },
		OnConfigured: func(s agent.Settings) { f.configured = append(f.configured, s) },
		OnError:      func(err error) { f.errs = append(f.errs, err) },
	}
	f.a = newAgent(&f.stdin, make(chan agent.Event), make(chan struct{}), func() { f.terminated = true }, nil, ext, options)
	f.a.begin()
	t.Cleanup(func() {
		if !f.a.Exited() {
			f.a.Stop()
		}
	})
	return f
}

func (f *fixture) feed(line string) { f.a.Handle(parse([]byte(line))) }

func (f *fixture) written() record {
	f.t.Helper()
	line := f.stdin.String()
	f.stdin.Reset()
	var r record
	if json.Unmarshal([]byte(line), &r) != nil {
		f.t.Fatalf("want one JSON-RPC record, got %q", line)
	}
	return r
}

func (f *fixture) wantJSON(raw json.RawMessage, want string) {
	f.t.Helper()
	var got, expected any
	if json.Unmarshal(raw, &got) != nil || json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(got, expected) {
		f.t.Fatalf("got %s, want %s", raw, want)
	}
}

func (f *fixture) request(method, params string) string {
	f.t.Helper()
	r := f.written()
	if r.Method != method || r.ID == nil {
		f.t.Fatalf("want request %s, got %+v", method, r)
	}
	f.wantJSON(r.Params, params)
	return string(r.ID)
}

func (f *fixture) reply(id, result string) {
	f.feed(fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"result":%s}`, id, result))
}

func (f *fixture) refuse(id, message string) {
	f.feed(fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"error":{"code":-32603,"message":%q}}`, id, message))
}

func (f *fixture) update(update string) {
	f.feed(`{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":` + update + `}}`)
}

func (f *fixture) send(id string) {
	f.t.Helper()
	if err := f.a.Send(agent.Input{MessageID: id, Text: id, Content: id}); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) prompt(texts ...string) string {
	f.t.Helper()
	var blocks []string
	for _, text := range texts {
		blocks = append(blocks, fmt.Sprintf(`{"type":"text","text":%q}`, text))
	}
	return f.request("session/prompt", `{"sessionId":"s","prompt":[`+strings.Join(blocks, ",")+`]}`)
}

func (f *fixture) initialize() {
	f.t.Helper()
	id := f.request("initialize", `{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"ox","version":"1"}}`)
	f.reply(id, `{"protocolVersion":1}`)
}

const sessionParams = `"cwd":"/work","_meta":{"marker":true},"mcpServers":[{"name":"ox","command":"/bin/forward","args":[],"env":[{"name":"A","value":"first"},{"name":"Z","value":"last"}]}]`

func options(model, effort string) string {
	return fmt.Sprintf(`"configOptions":[{"id":"level","category":"thought_level","currentValue":%q},{"id":"family","category":"model","currentValue":%q}]`, effort, model)
}

func (f *fixture) setting(id, value string) string {
	f.t.Helper()
	return f.request("session/set_config_option", fmt.Sprintf(`{"sessionId":"s","configId":%q,"value":%q}`, id, value))
}

func (f *fixture) ready() {
	f.t.Helper()
	f.initialize()
	f.reply(f.request("session/new", `{`+sessionParams+`}`), `{"sessionId":"s",`+options("default", "high")+`}`)
	if !slices.Equal(f.tokens, []string{"s"}) {
		f.t.Fatalf("new tokens: %q", f.tokens)
	}
	f.reply(f.setting("family", "m"), `{`+options("m", "high")+`}`)
	f.reply(f.setting("level", "low"), `{`+options("m", "low")+`}`)
}

func TestStartAndPromptQueue(t *testing.T) {
	f := newFixture(t, "")
	f.send("first")
	f.send("second")
	f.ready()
	id := f.prompt("first", "second")
	if got := f.a.Snapshot().Queued; len(got) != 0 || f.a.Idle() {
		t.Fatalf("queued: %+v", got)
	}
	for i, want := range []string{"first", "second"} {
		if u := f.updates[len(f.updates)-2+i]; u.Type != agent.UpdatePrompt || u.MessageID != want {
			t.Fatal(u)
		}
	}
	f.reply(id, `{"stopReason":"end_turn"}`)
	if u := f.updates[len(f.updates)-2]; u.Type != agent.UpdateResult || u.MessageID != "second" {
		t.Fatal(u)
	}
}

func TestResume(t *testing.T) {
	for _, message := range []string{"", "gone", "busy"} {
		f := newFixture(t, "s")
		f.send("held")
		f.initialize()
		id := f.request("session/resume", `{"sessionId":"s",`+sessionParams+`}`)
		if message == "" {
			f.reply(id, `{`+options("m", "low")+`}`)
			f.reply(f.setting("family", "m"), `{`+options("m", "high")+`}`)
			f.reply(f.setting("level", "low"), `{`+options("m", "low")+`}`)
			f.prompt("held")
			if len(f.tokens) != 0 {
				t.Errorf("resume reported tokens %q", f.tokens)
			}
			continue
		}
		f.refuse(id, message)
		want := message
		var tokens []string
		if message == "gone" {
			want = agent.LostConversation("prog")
			tokens = []string{""}
			if len(f.errs) != 1 || f.errs[0].Error() != message {
				t.Errorf("errors: %v", f.errs)
			}
		}
		last := f.updates[len(f.updates)-2:]
		if !f.a.Exited() || !slices.Equal(f.tokens, tokens) || last[0].Type != agent.UpdatePromptCancelled || last[0].MessageID != "held" || last[1].Type != agent.UpdateExited || last[1].Error != want {
			t.Errorf("resume %q: tokens %q, updates %+v", message, f.tokens, last)
		}
	}
}

func TestStartupChecksSettings(t *testing.T) {
	f := newFixture(t, "")
	f.initialize()
	f.reply(f.request("session/new", `{`+sessionParams+`}`), `{"sessionId":"s","configOptions":[{"id":"family","category":"model","currentValue":"flat"}]}`)
	f.reply(f.setting("family", "m"), `{`+options("m", "high")+`}`)
	f.reply(f.setting("level", "low"), `{`+options("m", "low")+`}`)
	if !f.a.Idle() || f.terminated {
		t.Errorf("startup on a model without a level: %+v", f.updates)
	}
	for _, missing := range []bool{false, true} {
		f := newFixture(t, "")
		f.initialize()
		id := f.request("session/new", `{`+sessionParams+`}`)
		want := "prog selected thinking level high instead of low"
		if missing {
			f.reply(id, `{"sessionId":"s","configOptions":[{"id":"level","category":"thought_level","currentValue":"high"}]}`)
			want = "prog broke its protocol:"
		} else {
			f.reply(id, `{"sessionId":"s",`+options("m", "high")+`}`)
			f.reply(f.setting("family", "m"), `{`+options("m", "high")+`}`)
			f.reply(f.setting("level", "low"), `{`+options("m", "high")+`}`)
		}
		if !f.a.Exited() || !f.terminated || !strings.HasPrefix(f.updates[0].Error, want) {
			t.Errorf("startup updates: %+v", f.updates)
		}
	}
}

func TestTurn(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	const usage = `{"sessionUpdate":"usage_update","used":12,"size":100}`
	f.update(usage)
	if len(f.updates) != 0 {
		t.Fatal("published context before the first prompt")
	}
	f.send("a")
	id := f.prompt("a")
	f.updates = nil
	f.update(`{"sessionUpdate":"agent_message_chunk","messageId":"1","content":{"type":"text","text":"first"}}`)
	f.update(`{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"thinking"}}`)
	f.update(`{"sessionUpdate":"tool_call","toolCallId":"x","name":"read","rawInput":{"file":"abc"}}`)
	f.update(`{"sessionUpdate":"tool_call_update","toolCallId":"x","status":"pending"}`)
	f.update(`{"sessionUpdate":"tool_call_update","toolCallId":"x","status":"completed","rawOutput":"raw","content":[{"content":{"type":"text","text":"one"}},{"content":{"type":"image"}},{"content":{"type":"text","text":"two"}}]}`)
	f.update(`{"sessionUpdate":"tool_call_update","toolCallId":"y","status":"failed","rawOutput":"error"}`)
	f.update(`{"sessionUpdate":"agent_message_chunk","messageId":"2","content":{"type":"text","text":"la"}}`)
	f.update(`{"sessionUpdate":"agent_message_chunk","messageId":"2","content":{"type":"text","text":"st"}}`)
	f.update(usage)
	f.update(usage)
	f.reply(id, `{"stopReason":"end_turn"}`)
	want := []agent.Update{
		{Type: agent.UpdateTextDelta, Text: "first"},
		{Type: agent.UpdateReasoningDelta, Text: "thinking"},
		{Type: agent.UpdateToolUse, ToolUseID: "x", ToolName: "read", Input: json.RawMessage(`{"file":"abc"}`)},
		{Type: agent.UpdateToolResult, ToolUseID: "x", Result: &agent.Result{Text: "one\ntwo"}},
		{Type: agent.UpdateToolResult, ToolUseID: "y", Result: &agent.Result{Text: "error", IsError: true}},
		{Type: agent.UpdateTextDelta, Text: "la"},
		{Type: agent.UpdateTextDelta, Text: "st"},
		agent.ContextUpdate(&agent.ContextUsage{Tokens: 12, Window: 100}),
		{Type: agent.UpdateResult, Result: &agent.Result{Text: "last"}},
		{Type: agent.UpdateState, State: agent.StateIdle},
	}
	for i := range want {
		want[i].MessageID = "a"
	}
	if !f.a.Idle() || !f.a.Parkable() || !reflect.DeepEqual(f.updates, want) {
		t.Errorf("turn: %+v", f.updates)
	}
}

func TestPromptImages(t *testing.T) {
	f := newFixture(t, "")
	for _, in := range []agent.Input{{MessageID: "a", Content: "look", Images: []agent.Image{{MimeType: "image/png", Data: []byte{1, 2}}}}, {MessageID: "b", Content: "also", Images: []agent.Image{{MimeType: "image/jpeg", Data: []byte{3}}}}} {
		if err := f.a.Send(in); err != nil {
			t.Fatal(err)
		}
	}
	f.ready()
	f.request("session/prompt", `{"sessionId":"s","prompt":[{"type":"text","text":"look"},{"type":"image","mimeType":"image/png","data":"AQI="},{"type":"text","text":"also"},{"type":"image","mimeType":"image/jpeg","data":"Aw=="}]}`)
}

func TestPromptErrorsAdvanceQueue(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	f.send("a")
	f.send("b")
	f.send("c")
	f.refuse(f.prompt("a"), "busy")
	f.reply(f.prompt("b", "c"), `{"stopReason":"max_tokens"}`)
	var results []agent.Result
	for _, u := range f.updates {
		if u.Type == agent.UpdateResult {
			results = append(results, *u.Result)
		}
	}
	if !slices.Equal(results, []agent.Result{{Text: "busy", IsError: true}, {Text: "prog stopped: max_tokens", IsError: true}}) {
		t.Errorf("results: %+v", results)
	}
}

const (
	nativeCall   = `{"name":"other","toolCallId":"t","rawInput":{"file":"abc"}}`
	questionCall = `{"name":"AskUserQuestion","toolCallId":"q","rawInput":{"questions":[{"question":"Q","header":"Topic"}]}}`
	allowed      = `{"outcome":"selected","optionId":"yes"}`
	denied       = `{"outcome":"selected","optionId":"no"}`
	cancelled    = `{"outcome":"cancelled"}`
)

func (f *fixture) permission(id, call, outcome string) {
	f.t.Helper()
	f.feed(fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"method":"session/request_permission","params":{"sessionId":"s","toolCall":%s,"options":[{"kind":"reject_once","optionId":"no"},{"kind":"allow_once","optionId":"yes"}]}}`, id, call))
	if outcome == "" {
		if f.stdin.Len() != 0 {
			f.t.Fatalf("expected a held request, wrote %s", &f.stdin)
		}
		return
	}
	f.outcome(id, outcome)
}

func (f *fixture) outcome(id, outcome string) {
	f.t.Helper()
	r := f.written()
	if string(r.ID) != id {
		f.t.Fatalf("permission ID: %s, want %s", r.ID, id)
	}
	f.wantJSON(r.Result, `{"outcome":`+outcome+`}`)
}

func TestPermissions(t *testing.T) {
	for _, mode := range []agent.PermissionMode{agent.Manual, agent.Auto, agent.YOLO} {
		t.Run(string(mode), func(t *testing.T) {
			f := newFixture(t, "")
			f.ready()
			f.send("a")
			f.prompt("a")
			if err := f.a.SetPermissionMode(mode); err != nil {
				t.Fatal(err)
			}
			f.updates = nil
			f.permission("2", `{"name":"ours"}`, allowed)
			if mode != agent.Manual {
				f.permission("3", nativeCall, allowed)
			}
			if len(f.updates) != 0 || len(f.a.Snapshot().Approvals) != 0 {
				t.Fatalf("immediate approvals: %+v", f.updates)
			}
			if mode == agent.Manual {
				f.permission(`"p"`, nativeCall, "")
				s := f.a.Snapshot()
				if s.State != agent.StateRequiresAction || len(s.Approvals) != 1 || s.Approvals[0].RequestID != `"p"` || s.Approvals[0].ToolName != "other" {
					t.Fatalf("native approval: %+v", s)
				}
				if len(f.updates) != 2 || f.updates[0].Type != agent.UpdateState || f.updates[0].State != agent.StateRequiresAction || f.updates[1].Type != agent.UpdateApproval || f.updates[1].RequestID != `"p"` || !bytes.Equal(f.updates[1].Request, s.Approvals[0].Request) {
					t.Fatalf("updates: %+v", f.updates)
				}
				f.wantJSON(s.Approvals[0].Request, `{"tool_name":"other","input":{"file":"abc"},"tool_use_id":"t"}`)
			}
			if mode == agent.Auto {
				f.permission("1", `{"name":"write","toolCallId":"w","rawInput":{"file":"/outside/abc"}}`, "")
				if pending := f.a.Snapshot().Approvals; len(pending) != 1 || pending[0].RequestID != "1" {
					t.Fatalf("missing permission request: %+v", pending)
				}
			}
			f.permission("4", questionCall, "")
			if u := f.updates[len(f.updates)-1]; u.Type != agent.UpdateApproval || u.RequestID != "4" {
				t.Errorf("question: %+v", u)
			}
		})
	}
	f := newFixture(t, "")
	f.ready()
	f.permission("1", `{"name":"ours"}`, cancelled)
	f.send("a")
	f.prompt("a")
	f.feed(`{"jsonrpc":"2.0","id":9,"method":"unknown","params":{}}`)
	if r := f.written(); string(r.ID) != "9" || r.Error == nil || r.Error.Code != jsonrpc.MethodNotFound || len(f.errs) != 1 {
		t.Fatalf("unknown method: %+v, logged %v", r, f.errs)
	}
	f.feed(`{"jsonrpc":"2.0","id":10,"method":"session/request_permission","params":{"toolCall":{"name":"ours"},"options":[{"kind":"allow_once","optionId":"yes"}]}}`)
	if u := f.updates[len(f.updates)-1]; !f.a.Exited() || !strings.Contains(u.Error, "broke its protocol") || !strings.Contains(u.Error, "reject_once") {
		t.Errorf("missing reject_once: %+v", u)
	}
}

func TestApprove(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	f.send("a")
	id := f.prompt("a")
	approve := func(id string, response agent.ApprovalResponse, outcome string) {
		t.Helper()
		if err := f.a.Approve(id, response); err != nil {
			t.Fatal(err)
		}
		f.outcome(id, outcome)
	}
	f.permission(`"p"`, nativeCall, "")
	f.updates = nil
	approve(`"p"`, agent.Allow{}, allowed)
	if len(f.updates) != 2 || f.updates[0].Type != agent.UpdateApprovalAnswered || f.updates[0].RequestID != `"p"` || f.updates[1].Type != agent.UpdateState || f.updates[1].State != agent.StateRunning {
		t.Fatalf("after allow: %+v", f.updates)
	}
	if err := f.a.Approve(`"p"`, agent.Allow{}); !errors.Is(err, agent.ErrApprovalNotFound) {
		t.Errorf("stale approval: %v", err)
	}
	f.permission("1", nativeCall, "")
	f.permission("2", questionCall, "")
	approve("1", agent.Deny{Message: "no"}, denied)
	if err := f.a.Approve("2", agent.Allow{}); !errors.Is(err, agent.ErrApprovalInputRequired) || f.stdin.Len() != 0 {
		t.Fatalf("missing input: %v, wrote %s", err, &f.stdin)
	}
	if s := f.a.Snapshot(); s.State != agent.StateRequiresAction || len(s.Approvals) != 1 || s.Approvals[0].RequestID != "2" {
		t.Fatalf("pending question: %+v", s)
	}
	args := json.RawMessage(`{"questions":[{"header":"Topic","question":"Q"}]}`)
	first := json.RawMessage(`{"answers":{"Q":"first"}}`)
	second := json.RawMessage(`{"answers":{"Q":"second"}}`)
	approve("2", agent.Allow{UpdatedInput: first}, allowed)
	f.permission("3", questionCall, "")
	approve("3", agent.Allow{UpdatedInput: second}, allowed)
	if _, ok := f.a.TakeAnswers(json.RawMessage(`{"questions":[]}`)); ok {
		t.Error("returned answers for different arguments")
	}
	for _, want := range []json.RawMessage{first, second} {
		if got, ok := f.a.TakeAnswers(args); !ok || !bytes.Equal(got, want) {
			t.Errorf("took %s, %v, want %s", got, ok, want)
		}
	}
	if _, ok := f.a.TakeAnswers(args); ok {
		t.Error("returned an answer twice")
	}
	f.permission("4", questionCall, "")
	approve("4", agent.Allow{UpdatedInput: first}, allowed)
	f.reply(id, `{"stopReason":"end_turn"}`)
	if _, ok := f.a.TakeAnswers(args); ok {
		t.Error("returned an answer after turn end")
	}
}

func TestWithdrawApproval(t *testing.T) {
	for _, exit := range []bool{false, true} {
		f := newFixture(t, "")
		f.ready()
		f.send("a")
		id := f.prompt("a")
		f.permission("1", nativeCall, "")
		f.updates = nil
		if exit {
			f.a.Handle(process.Exit{})
		} else {
			f.reply(id, `{"stopReason":"end_turn"}`)
		}
		if f.updates[0].Type != agent.UpdateApprovalCancelled || f.updates[0].RequestID != "1" || len(f.a.Snapshot().Approvals) != 0 {
			t.Errorf("exit %v: %+v", exit, f.updates)
		}
	}
}

func TestInterrupt(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	var calls []string
	end := func() { calls = append(calls, "end") }
	done := func(err error) {
		if err != nil {
			t.Error(err)
		}
		calls = append(calls, "done")
	}
	f.a.Interrupt(end, done)
	if !slices.Equal(calls, []string{"end", "done"}) {
		t.Fatalf("idle interrupt: %q", calls)
	}
	calls = nil
	f.send("a")
	id := f.prompt("a")
	f.send("b")
	f.permission("1", nativeCall, "")
	f.updates = nil
	f.a.Interrupt(end, done)
	f.a.Interrupt(end, done)
	line, _ := f.stdin.ReadBytes('\n')
	f.wantJSON(line, `{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s"}}`)
	f.outcome("1", cancelled)
	if err := f.a.Approve("1", agent.Allow{}); !errors.Is(err, agent.ErrApprovalNotFound) {
		t.Errorf("after interrupt: %v", err)
	}
	f.permission("2", `{"name":"ours"}`, cancelled)
	f.update(`{"sessionUpdate":"tool_call_update","toolCallId":"x","status":"failed"}`)
	if len(calls) != 0 || len(f.updates) != 2 || !f.updates[0].Interrupted || f.updates[0].Type != agent.UpdatePromptCancelled || f.updates[0].MessageID != "b" || f.updates[1].Type != agent.UpdateApprovalCancelled || f.updates[1].RequestID != "1" {
		t.Fatalf("during interrupt: %q %+v", calls, f.updates)
	}
	f.reply(id, `{"stopReason":"cancelled"}`)
	if !slices.Equal(calls, []string{"end", "end", "done", "done"}) || !f.a.Idle() || f.updates[2].Type != agent.UpdateResult || *f.updates[2].Result != (agent.Result{Text: "Interrupted", IsError: true, Interrupted: true}) {
		t.Fatalf("after interrupt: %q %+v", calls, f.updates)
	}
}

func TestBuiltinsWaitTheirTurn(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	f.send("a")
	for _, kind := range []agent.Builtin{agent.Clear, agent.Compact} {
		if err := f.a.Send(agent.Input{MessageID: string(kind), Builtin: kind}); err != nil {
			t.Fatal(err)
		}
	}
	f.send("b")
	f.updates = nil
	f.reply(f.prompt("a"), `{"stopReason":"end_turn"}`)
	id := f.request("session/new", `{`+sessionParams+`}`)
	if q := f.a.Snapshot().Queued; len(q) != 2 || q[0].MessageID != "compact" || q[1].MessageID != "b" {
		t.Fatalf("during clear: %+v", q)
	}
	f.updates = nil
	f.reply(id, `{"sessionId":"s2",`+options("default", "high")+`}`)
	if !slices.Equal(f.tokens, []string{"s", "s2"}) {
		t.Fatalf("tokens: %q", f.tokens)
	}
	f.reply(f.request("session/set_config_option", `{"sessionId":"s2","configId":"family","value":"m"}`), `{`+options("m", "high")+`}`)
	f.reply(f.request("session/set_config_option", `{"sessionId":"s2","configId":"level","value":"low"}`), `{`+options("m", "low")+`}`)
	f.request("session/prompt", `{"sessionId":"s2","prompt":[{"type":"text","text":"b"}]}`)
	if u := f.updates[0]; u.Type != agent.UpdateResult || u.MessageID != "clear" || *u.Result != (agent.Result{Text: "Conversation cleared"}) {
		t.Errorf("clear: %+v", u)
	}
	if u := f.updates[1]; u.Type != agent.UpdatePromptCancelled || u.MessageID != "compact" || u.Error != "prog does not run /compact" {
		t.Errorf("refusal: %+v", u)
	}
}

func TestClearFailure(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	f.send("a")
	f.update(`{"sessionUpdate":"usage_update","used":12,"size":100}`)
	f.reply(f.prompt("a"), `{"stopReason":"end_turn"}`)
	clear := func() string {
		t.Helper()
		if err := f.a.Send(agent.Input{MessageID: "clear", Builtin: agent.Clear}); err != nil {
			t.Fatal(err)
		}
		f.updates = nil
		return f.request("session/new", `{`+sessionParams+`}`)
	}
	f.refuse(clear(), "busy")
	want := []agent.Update{
		{Type: agent.UpdateResult, MessageID: "clear", Result: &agent.Result{Text: "busy", IsError: true}},
		{Type: agent.UpdateState, State: agent.StateIdle},
	}
	if !reflect.DeepEqual(f.updates, want) || !slices.Equal(f.tokens, []string{"s"}) {
		t.Fatalf("refused clear: %+v, tokens %q", f.updates, f.tokens)
	}
	f.send("b")
	f.reply(f.prompt("b"), `{"stopReason":"end_turn"}`)
	f.reply(clear(), `{"sessionId":"s2",`+options("default", "high")+`}`)
	f.reply(f.request("session/set_config_option", `{"sessionId":"s2","configId":"family","value":"m"}`), `{`+options("m", "high")+`}`)
	f.reply(f.request("session/set_config_option", `{"sessionId":"s2","configId":"level","value":"low"}`), `{`+options("m", "low")+`}`)
	if len(f.updates) != 3 || !reflect.DeepEqual(f.updates[1], agent.ContextUpdate(nil)) {
		t.Errorf("after clear: %+v", f.updates)
	}
}

func TestUsage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newFixture(t, "")
		windows := []agent.UsageWindow{{IntervalSeconds: 604800}, {IntervalSeconds: 18000}}
		var calls []agent.ModelEffort
		var err error
		f.a.ext.Usage = func(s agent.ModelEffort) ([]agent.UsageWindow, error) {
			calls = append(calls, s)
			return windows, err
		}
		f.ready()
		turn := func(id string) {
			f.send(id)
			f.reply(f.prompt(id), `{"stopReason":"end_turn"}`)
			f.updates = nil
		}
		turn("a")
		f.a.Handle(<-f.a.Events())
		want := agent.Update{Type: agent.UpdateUsage, Usage: []agent.UsageWindow{windows[1], windows[0]}}
		if !reflect.DeepEqual(f.updates, []agent.Update{want}) || !slices.Equal(calls, []agent.ModelEffort{{Model: "m", Effort: "low"}}) {
			t.Fatalf("calls %+v, updates %+v", calls, f.updates)
		}
		turn("b")
		synctest.Wait()
		turn("c")
		synctest.Wait()
		f.a.Handle(<-f.a.Events())
		if len(calls) != 2 || len(f.updates) != 0 {
			t.Fatalf("overlap: calls %+v, updates %+v", calls, f.updates)
		}
		err = errors.New("offline")
		turn("d")
		f.a.Handle(<-f.a.Events())
		if len(f.updates) != 0 || len(f.errs) != 1 || f.errs[0].Error() != "read prog usage: offline" {
			t.Errorf("usage error: %v, updates %+v", f.errs, f.updates)
		}
	})
}

func TestConfigure(t *testing.T) {
	f := newFixture(t, "")
	f.ready()
	var replies []error
	done := func(err error) { replies = append(replies, err) }
	f.a.Configure(agent.ModelEffort{Model: "m", Effort: "medium"}, done)
	f.reply(f.setting("level", "medium"), `{`+options("m", "medium")+`}`)
	f.a.Configure(agent.ModelEffort{Model: "next", Effort: "medium"}, done)
	f.reply(f.setting("family", "next"), `{`+options("next", "high")+`}`)
	f.refuse(f.setting("level", "medium"), "not offered")
	want := []agent.Settings{{Model: "m", Effort: "medium", PermissionMode: agent.Manual}, {Model: "next", Effort: "high", PermissionMode: agent.Manual}}
	if !slices.Equal(f.configured, want) || len(replies) != 2 || replies[0] != nil || replies[1] == nil || replies[1].Error() != "not offered" || !f.a.Idle() {
		t.Errorf("configured: %+v, replies %v", f.configured, replies)
	}
	const flat = `{"configOptions":[{"id":"family","category":"model","currentValue":"flat"}]}`
	f.configured, replies = nil, nil
	f.a.Configure(agent.ModelEffort{Model: "flat"}, done)
	f.reply(f.setting("family", "flat"), flat)
	f.a.Configure(agent.ModelEffort{Model: "m", Effort: "low"}, done)
	f.reply(f.setting("family", "m"), `{`+options("m", "high")+`}`)
	f.reply(f.setting("level", "low"), `{`+options("m", "low")+`}`)
	f.a.Configure(agent.ModelEffort{Model: "flat", Effort: "medium"}, done)
	f.reply(f.setting("family", "flat"), flat)
	want = []agent.Settings{{Model: "flat", PermissionMode: agent.Manual}, {Model: "m", Effort: "low", PermissionMode: agent.Manual}, {Model: "flat", PermissionMode: agent.Manual}}
	if !slices.Equal(f.configured, want) || len(replies) != 3 || replies[0] != nil || replies[1] != nil || replies[2] == nil || replies[2].Error() != "prog offers no thinking level for model flat" || f.stdin.Len() != 0 || !f.a.Idle() {
		t.Errorf("models without a level: %+v, replies %v, wrote %s", f.configured, replies, &f.stdin)
	}
}

func TestStartupExitShowsStderr(t *testing.T) {
	for _, timeout := range []bool{false, true} {
		f := newFixture(t, "")
		want := "loading"
		if timeout {
			f.a.Handle(startupTimeout{})
			if !f.terminated || f.a.Exited() {
				t.Fatal("timeout should terminate and wait for exit")
			}
			want = "prog did not answer within one minute\nloading"
		}
		f.a.Handle(process.Exit{Stderr: "loading"})
		if !f.a.Exited() || f.updates[0].Error != want {
			t.Errorf("startup exit: %+v", f.updates)
		}
	}
}
