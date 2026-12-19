package pi

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
)

// fixture is an agent over a buffer for Pi's stdin and no process. The test
// feeds Pi's records through Handle and reads what the agent writes and
// publishes.
type fixture struct {
	t          *testing.T
	a          *Agent
	stdin      *bytes.Buffer
	updates    []agent.Update
	resumable  []string
	configured []agent.Settings
	errs       []error
	terminated int
}

// newFixture starts an agent on model p/m at low effort in Manual, with
// the fixture's Ox catalog, after changing its options with change.
func newFixture(t *testing.T, change func(*agent.Options)) *fixture {
	t.Helper()
	t.Helper()
	f := &fixture{t: t, stdin: &bytes.Buffer{}}
	dir := t.TempDir()
	options := agent.Options{
		SessionID: "s", Workspace: dir, Directory: dir,
		Settings: agent.Settings{Model: "p/m", Effort: "low", PermissionMode: agent.Manual},
		MCP:      agent.MCPServer{Name: "ox", Tools: []string{"list_sessions", "create_top_level_session", "shell", "shell_process"}},

		OnUpdate: func(u agent.Update) {
			u.Time = time.Time{}
			f.updates = append(f.updates, u)
		},
		OnResumable:  func(token string) { f.resumable = append(f.resumable, token) },
		OnConfigured: func(s agent.Settings) { f.configured = append(f.configured, s) },
		OnError:      func(err error) { f.errs = append(f.errs, err) },
	}
	if change != nil {
		change(&options)
	}
	f.a = newAgent(f.stdin, make(chan agent.Event), make(chan struct{}), func() { f.terminated++ }, nil, options)
	f.a.begin()
	t.Cleanup(func() {
		if !f.a.Exited() {
			f.a.Stop()
		}
	})
	return f
}

// feed hands Pi's records to the agent.
func (f *fixture) feed(records ...string) {
	f.t.Helper()
	for _, r := range records {
		f.a.Handle(parse([]byte(r)))
	}
}

// command is one record the agent wrote to Pi.
type command struct {
	ID                 string `json:"id"`
	Type               string `json:"type"`
	Message            string `json:"message"`
	StreamingBehavior  string `json:"streamingBehavior"`
	CustomInstructions string `json:"customInstructions"`
	Provider           string `json:"provider"`
	ModelID            string `json:"modelId"`
	Level              string `json:"level"`
	Value              string `json:"value"`
	Cancelled          bool   `json:"cancelled"`
	Images             []struct {
		MimeType string `json:"mimeType"`
		Data     []byte `json:"data"`
	} `json:"images"`
}

// written returns the records the agent wrote since the last call.
func (f *fixture) written() []command {
	f.t.Helper()
	var commands []command
	for line := range strings.Lines(f.stdin.String()) {
		var c command
		if err := json.Unmarshal([]byte(line), &c); err != nil {
			f.t.Fatalf("the agent wrote %q: %v", line, err)
		}
		commands = append(commands, c)
	}
	f.stdin.Reset()
	return commands
}

// types are the types of commands, in order.
func types(commands []command) []string {
	var t []string
	for _, c := range commands {
		t = append(t, c.Type)
	}
	return t
}

// one returns the only record written since the last call, of type kind.
func (f *fixture) one(kind string) command {
	f.t.Helper()
	commands := f.written()
	if len(commands) != 1 || commands[0].Type != kind {
		f.t.Fatalf("the agent wrote %v, not one %s", types(commands), kind)
	}
	return commands[0]
}

// these returns the records written since the last call, which must be of
// kinds, in order.
func (f *fixture) these(kinds ...string) []command {
	f.t.Helper()
	commands := f.written()
	if !slices.Equal(types(commands), kinds) {
		f.t.Fatalf("the agent wrote %v, not %v", types(commands), kinds)
	}
	return commands
}

func response(id, command string, success bool, data string) string {
	if data == "" {
		data = "null"
	}
	return fmt.Sprintf(`{"type":"response","id":%q,"command":%q,"success":%v,"data":%s,"error":"refused"}`, id, command, success, data)
}

func stateData(model, level, file string, messages int) string {
	provider, id, _ := strings.Cut(model, "/")
	return fmt.Sprintf(`{"model":{"provider":%q,"id":%q},"thinkingLevel":%q,"sessionFile":%q,"messageCount":%d}`, provider, id, level, file, messages)
}

// ready answers the startup get_state with the asked model and level.
func (f *fixture) ready() {
	f.t.Helper()
	c := f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/s.jsonl", 0)))
}

// send sends an input whose ID and text are id.
func (f *fixture) send(id string) {
	f.t.Helper()
	if err := f.a.Send(agent.Input{MessageID: id, Text: id, Content: id}); err != nil {
		f.t.Fatal(err)
	}
}

// kinds are the published updates' types, with a state update's state, since
// the last call.
func (f *fixture) kinds() []string {
	var k []string
	for _, u := range f.updates {
		s := u.Type
		if u.Type == agent.UpdateState {
			s += " " + u.State
		}
		if u.MessageID != "" {
			s += " " + u.MessageID
		}
		k = append(k, s)
	}
	f.updates = nil
	return k
}

func (f *fixture) wantKinds(want ...string) {
	f.t.Helper()
	if got := f.kinds(); !slices.Equal(got, want) {
		f.t.Errorf("published %q, want %q", got, want)
	}
}

const (
	userMessage   = `{"type":"message_start","message":{"role":"user","content":[{"type":"text","text":"x"}]}}`
	systemMessage = `{"type":"message_start","message":{"role":"system","content":""}}`
	agentStart    = `{"type":"agent_start"}`
	settled       = `{"type":"agent_settled","aborted":false}`
	abortSettled  = `{"type":"agent_settled","aborted":true}`
)

func assistantEnd(text, stopReason, errorMessage string) string {
	return fmt.Sprintf(`{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":%q}],"stopReason":%q,"errorMessage":%q}}`, text, stopReason, errorMessage)
}

// Pi's startup state must show the model and thinking level Ox asked for.
func TestStartupChecksPiState(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	if f.a.Exited() || !f.a.Idle() {
		t.Fatal("the agent did not become ready")
	}
	for name, data := range map[string]string{
		"another model": stateData("p/other", "low", "", 0),
		"another level": stateData("p/m", "medium", "", 0),
	} {
		f := newFixture(t, nil)
		f.send("held")
		c := f.one("get_state")
		f.feed(response(c.ID, "get_state", true, data))
		if !f.a.Exited() || f.terminated == 0 {
			t.Fatalf("%s: the agent did not end", name)
		}
		last := f.updates[len(f.updates)-1]
		if last.Type != agent.UpdateExited || !strings.HasPrefix(last.Error, "pi selected") || last.MessageID != "held" {
			t.Errorf("%s: last update %+v", name, last)
		}
		if !slices.ContainsFunc(f.updates, func(u agent.Update) bool { return u.Type == agent.UpdatePromptCancelled }) {
			t.Errorf("%s: the held prompt was not returned: %+v", name, f.updates)
		}
	}
}

// Pi that does not answer within the startup limit is asked to exit, and its
// exit ends the agent with the timeout and Pi's stderr.
func TestTimedOutStartShowsStderr(t *testing.T) {
	f := newFixture(t, nil)
	f.a.Handle(startupTimeout{})
	if f.terminated != 1 || f.a.Exited() {
		t.Fatalf("the timed-out start: terminated %d, exited %v", f.terminated, f.a.Exited())
	}
	f.a.Handle(process.Exit{Err: errors.New("signal: terminated"), Stderr: "loading"})
	if last := f.updates[len(f.updates)-1]; last.Error != "pi did not answer within one minute\nloading" {
		t.Errorf("the timed-out start ended with %q", last.Error)
	}
}

const boundary = `{"type":"extension_ui_request","method":"input","title":"ox:next-input","id":"step"}`

func TestPromptsAtStepBoundary(t *testing.T) {
	f := newFixture(t, nil)
	f.send("a")
	f.send("b")
	f.ready()
	first := f.one("prompt")
	if first.Message != "a\n\nb" || first.StreamingBehavior != "steer" {
		t.Errorf("first prompt %+v", first)
	}
	f.feed(response(first.ID, "prompt", true, `{"disposition":"started"}`), agentStart, systemMessage, userMessage)
	f.wantKinds("prompt_queued a", "state running a", "prompt_queued b", "prompt a", "prompt b")
	for _, in := range []agent.Input{{MessageID: "c", From: "child", Content: "same"}, {MessageID: "d", From: "other", Content: "report"}, {MessageID: "e", Content: "same", Images: []agent.Image{{MimeType: "image/png", Data: []byte{42}}}}} {
		if err := f.a.Send(in); err != nil {
			t.Fatal(err)
		}
	}
	f.feed(`{"type":"turn_end"}`)
	f.these()
	f.feed(boundary)
	second := f.one("prompt")
	if second.Message != "same\n\nreport\n\nsame" || len(second.Images) != 1 || !bytes.Equal(second.Images[0].Data, []byte{42}) {
		t.Fatal(second)
	}
	f.feed(response(second.ID, "prompt", true, `{"disposition":"queued"}`))
	if c := f.one("extension_ui_response"); c.ID != "step" {
		t.Fatal(c)
	}
	f.wantKinds("prompt_queued c", "prompt_queued d", "prompt_queued e")
	if got := f.a.Snapshot().Queued; len(got) != 3 {
		t.Fatal(got)
	}
	f.feed(userMessage)
	f.wantKinds("prompt c", "prompt d", "prompt e")
	f.feed(assistantEnd("done", "stop", ""), settled)
	f.wantKinds("result e", "state idle e")
	if !f.a.Idle() {
		t.Error("the agent is not idle after the run")
	}
}

func (f *fixture) builtin(id string, kind agent.Builtin, arguments string) {
	f.t.Helper()
	if err := f.a.Send(agent.Input{MessageID: id, Text: "/" + string(kind), Builtin: kind, Content: arguments}); err != nil {
		f.t.Fatal(err)
	}
}

// A queued context command is a barrier: no later input can be steered into
// the preceding run, and the command gets its own result.
func TestCompactWaitsForRun(t *testing.T) {
	for _, tc := range []struct {
		name, text string
		success    bool
	}{
		{"success", "Conversation compacted", true},
		{"refused", "refused", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t, nil)
			f.running()
			f.send("steer")
			f.feed(boundary)
			steer := f.one("prompt")
			f.builtin("compact", agent.Compact, "retain the code changes")
			f.send("later")
			f.feed(response(steer.ID, "prompt", true, `{"disposition":"queued"}`), userMessage, boundary)
			f.these("extension_ui_response", "extension_ui_response")
			f.feed(assistantEnd("done", "stop", ""), settled)
			commands := f.these("get_session_stats", "compact")
			if commands[1].CustomInstructions != "retain the code changes" {
				t.Fatalf("compact command %+v", commands[1])
			}
			f.feed(response(commands[0].ID, "get_session_stats", true, "{}"))
			if tc.success {
				f.feed(`{"type":"compaction_start","reason":"manual"}`, `{"type":"compaction_end","reason":"manual"}`)
			}
			f.these()
			f.feed(response(commands[1].ID, "compact", tc.success, "{}"))
			stats := f.one("get_session_stats")
			f.feed(response(stats.ID, "get_session_stats", true, "{}"))
			if next := f.one("prompt"); next.Message != "later" {
				t.Fatalf("next prompt %+v", next)
			}
			var results []agent.Update
			for _, u := range f.updates {
				if u.Type == agent.UpdateResult {
					results = append(results, u)
				}
			}
			if len(results) != 2 || results[0].MessageID != "steer" || results[1].MessageID != "compact" || results[1].Result.IsError == tc.success || results[1].Result.Text != tc.text {
				t.Fatalf("results %+v", results)
			}
		})
	}
}

// A prompt's images go to Pi with it.
func TestPromptImages(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	png := []byte("\x89PNG\r\n\x1a\nrest")
	if err := f.a.Send(agent.Input{MessageID: "a", Content: "look", Images: []agent.Image{{ID: "i", MimeType: "image/png", Data: png}}}); err != nil {
		t.Fatal(err)
	}
	c := f.one("prompt")
	if len(c.Images) != 1 || c.Images[0].MimeType != "image/png" || !bytes.Equal(c.Images[0].Data, png) {
		t.Errorf("the prompt's images %+v", c.Images)
	}
}

func TestHandledAndRefusedPrompts(t *testing.T) {
	for _, running := range []bool{false, true} {
		for _, handled := range []bool{false, true} {
			t.Run(fmt.Sprintf("running=%v/handled=%v", running, handled), func(t *testing.T) {
				f := newFixture(t, nil)
				if running {
					f.running()
					f.send("earlier")
				} else {
					f.ready()
				}
				f.send("later")
				if running {
					f.feed(boundary)
					f.send("next") // not in the frame Pi is about to refuse
				}
				f.kinds()
				f.feed(response(f.one("prompt").ID, "prompt", handled, `{"disposition":"handled"}`))
				reason := "pi refused the input: refused"
				if handled {
					reason = "pi handled this input without adding it to the conversation"
				}
				for _, u := range f.updates {
					if u.Type == agent.UpdatePromptCancelled && (u.Error != reason || u.Interrupted) {
						t.Fatal(u)
					}
				}
				if running {
					f.wantKinds("prompt_cancelled earlier", "prompt_cancelled later")
					f.one("extension_ui_response")
					f.feed(boundary)
					c := f.one("prompt")
					if c.Message != "next" {
						t.Fatal(c)
					}
					f.feed(response(c.ID, "prompt", true, `{"disposition":"queued"}`), userMessage)
					f.wantKinds("prompt next")
				} else {
					f.wantKinds("prompt_cancelled later", "state idle later")
				}
				if f.a.Idle() == running || len(f.a.Snapshot().Queued) != 0 {
					t.Fatalf("unexpected snapshot: %+v", f.a.Snapshot())
				}
			})
		}
	}
}

// Pi refuses a prompt while it compacts, so inputs wait for compaction to
// end.
func TestCompactionHoldsWriting(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	f.feed(`{"type":"compaction_start","reason":"threshold"}`)
	f.send("a")
	if c := f.written(); len(c) != 0 {
		t.Fatalf("the agent wrote %v during compaction", types(c))
	}
	f.feed(`{"type":"compaction_end","reason":"threshold","aborted":false,"willRetry":false}`)
	f.these("get_session_stats", "prompt")
}

// running starts a run with input a, which Pi has taken.
func (f *fixture) running() {
	f.t.Helper()
	f.ready()
	f.send("a")
	c := f.one("prompt")
	f.feed(response(c.ID, "prompt", true, `{"disposition":"started"}`), agentStart, userMessage)
	f.kinds()
}

func TestGPTReasoningBoldLabel(t *testing.T) {
	const gpt = "openai/gpt-6.2-sol"
	for name, tc := range map[string]struct {
		model               string
		deltas              []string
		beforeEnd           string
		final, want         string
		aborted, interleave bool
	}{
		"split markers":      {gpt, []string{"*", "*", "Searching files", "*", "*", "\n\n"}, "", "**Searching files**", "Searching files", false, false},
		"stacked labels":     {gpt, []string{"**Searching**\n\n*", "*Comparing files**\n\n"}, "", "**Searching**\n\n**Comparing files**", "Searching Comparing files", false, false},
		"end-only labels":    {gpt, nil, "", "**Searching**\r\n**Comparing**", "Searching Comparing", false, false},
		"label with prose":   {gpt, []string{"**Searching**", "\n\n", "Check the tree"}, "**Searching**\n\nCheck the tree", "**Searching**\n\nCheck the tree", "**Searching**\n\nCheck the tree", false, false},
		"heading":            {gpt, []string{"## Searching"}, "## Searching", "## Searching", "## Searching", false, false},
		"inline bold":        {gpt, []string{"**Searching** files"}, "", "**Searching** files", "**Searching** files", false, false},
		"two bold spans":     {gpt, []string{"**Searching** and **comparing**"}, "", "**Searching** and **comparing**", "**Searching** and **comparing**", false, false},
		"escaped closing":    {gpt, []string{`**Searching\**`}, "", `**Searching\**`, `**Searching\**`, false, false},
		"even backslashes":   {gpt, []string{`**Searching\\**`}, "", `**Searching\\**`, `Searching\\`, false, false},
		"ordinary reasoning": {gpt, []string{"Searching"}, "Searching", "Searching", "Searching", false, false},
		"other provider":     {"anthropic/claude-haiku", []string{"**Searching**"}, "**Searching**", "**Searching**", "**Searching**", false, false},
		"interrupted block":  {gpt, []string{"**Searching"}, "", "", "**Searching", true, false},
		"end-only bold":      {gpt, nil, "", "**Searching**", "Searching", false, false},
		"end-only multiline": {gpt, nil, "", "**Searching**\nCheck the tree", "", false, false},
		"final is multiline": {gpt, []string{"**Searching**"}, "", "**Searching**\nCheck the tree", "**Searching**\nCheck the tree", false, false},
		"Codex GPT":          {"openai-codex/gpt-6.2-sol", []string{"**Searching**"}, "", "**Searching**", "Searching", false, false},
		"interleaved blocks": {gpt, []string{"*", "*Searching**"}, "Compare results", "**Searching**", "Compare results Searching", false, true},
		"prose after label":  {gpt, []string{"**Check** the tree"}, "Compare results", "**Check** the tree", "Compare results\n\n**Check** the tree", false, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t, func(o *agent.Options) { o.Settings.Model = tc.model })
			c := f.one("get_state")
			f.feed(response(c.ID, "get_state", true, stateData(tc.model, "low", "/sessions/s.jsonl", 0)))
			reasoning := func() string {
				var text strings.Builder
				for _, u := range f.updates {
					if u.Type == agent.UpdateReasoningDelta {
						text.WriteString(u.Text)
					}
				}
				return text.String()
			}
			f.feed(`{"type":"message_update","assistantMessageEvent":{"type":"thinking_start","contentIndex":0}}`)
			for _, delta := range tc.deltas {
				f.feed(fmt.Sprintf(`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":%q}}`, delta))
			}
			if tc.interleave {
				f.feed(
					`{"type":"message_update","assistantMessageEvent":{"type":"thinking_start","contentIndex":1}}`,
					`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":1,"delta":"**Compare results**\n\n"}}`,
					`{"type":"message_update","assistantMessageEvent":{"type":"thinking_end","contentIndex":1,"content":"**Compare results**"}}`,
				)
			}
			if got := reasoning(); got != tc.beforeEnd {
				t.Errorf("streamed reasoning = %q, want %q", got, tc.beforeEnd)
			}
			if tc.aborted {
				f.feed(assistantEnd("", "aborted", ""), abortSettled)
			} else {
				f.feed(fmt.Sprintf(`{"type":"message_update","assistantMessageEvent":{"type":"thinking_end","contentIndex":0,"content":%q}}`, tc.final))
			}
			if got := reasoning(); got != tc.want {
				t.Errorf("reasoning = %q, want %q", got, tc.want)
			}
			f.feed(`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"**Reply**"}}`)
			if got := f.updates[len(f.updates)-1]; got.Type != agent.UpdateTextDelta || got.Text != "**Reply**" {
				t.Errorf("reply update = %+v", got)
			}
		})
	}
}

// A run's text, reasoning, and top-level tool calls are published, and its
// result is its last assistant message's text, its error, or Interrupted.
func TestTurnUpdates(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(
		`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"hm"}}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"hi"}}`,
		`{"type":"tool_execution_start","toolCallId":"t1","toolName":"bash","args":{"command":"ls"}}`,
		`{"type":"tool_execution_start","toolCallId":"t1/1","toolName":"read","args":{},"parentToolCallId":"t1"}`,
		`{"type":"tool_execution_end","toolCallId":"t1/1","toolName":"read","result":{"content":[]},"isError":false,"parentToolCallId":"t1"}`,
		`{"type":"tool_execution_end","toolCallId":"t1","toolName":"bash","result":{"content":[{"type":"text","text":"out"},{"type":"image","data":"iVBORw0KGgo=","mimeType":"image/png"}]},"isError":true}`,
		assistantEnd("done", "stop", ""), settled,
	)
	var tool, result agent.Update
	for _, u := range f.updates {
		switch u.Type {
		case agent.UpdateToolUse:
			tool = u
		case agent.UpdateToolResult:
			result = u
		}
	}
	f.wantKinds("reasoning_delta a", "text_delta a", "tool_use a", "tool_result a", "result a", "state idle a")
	if tool.ToolUseID != "t1" || tool.ToolName != "bash" || string(tool.Input) != `{"command":"ls"}` {
		t.Errorf("tool_use %+v", tool)
	}
	if result.ToolUseID != "t1" || result.Result.Text != "out" || !result.Result.IsError || len(result.Images) != 1 || result.Images[0].MimeType != "image/png" {
		t.Errorf("tool_result %+v", result)
	}
	for name, c := range map[string]struct {
		records []string
		want    agent.Result
	}{
		"stop":    {[]string{assistantEnd("done", "stop", ""), settled}, agent.Result{Text: "done"}},
		"empty":   {[]string{assistantEnd("", "stop", ""), settled}, agent.Result{}},
		"error":   {[]string{assistantEnd("", "error", "429 rate limited"), settled}, agent.Result{Text: "429 rate limited", IsError: true}},
		"aborted": {[]string{assistantEnd("part", "aborted", ""), abortSettled}, agent.Result{Text: "Interrupted", IsError: true, Interrupted: true}},
	} {
		f := newFixture(t, nil)
		f.running()
		f.feed(c.records...)
		if got := f.updates[0]; got.Type != agent.UpdateResult || *got.Result != c.want {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// Each assistant message asks Pi for its session stats, whose context usage
// is published when it changes, and is published unknown after a compaction
// until Pi reports it again.
func TestContextIsPublished(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	stats := func(data string) {
		f.t.Helper()
		c := f.one("get_session_stats")
		f.feed(response(c.ID, "get_session_stats", true, data))
	}
	contexts := func() []*agent.ContextUsage {
		var c []*agent.ContextUsage
		for _, u := range f.updates {
			if u.Type == agent.UpdateContext {
				c = append(c, u.Context)
			}
		}
		f.updates = nil
		return c
	}
	f.feed(assistantEnd("hi", "stop", ""))
	stats(`{"contextUsage":{"tokens":60000,"contextWindow":200000,"percent":30}}`)
	if c := contexts(); len(c) != 1 || c[0] == nil || *c[0] != (agent.ContextUsage{Tokens: 60000, Window: 200000}) {
		t.Fatalf("the stats did not publish the context: %+v", c)
	}
	f.feed(assistantEnd("hi", "stop", ""))
	stats(`{"contextUsage":{"tokens":60000,"contextWindow":200000,"percent":30}}`)
	if c := contexts(); len(c) != 0 {
		t.Fatalf("an unchanged figure was published: %+v", c)
	}
	f.feed(`{"type":"compaction_start","reason":"threshold"}`, `{"type":"compaction_end","reason":"threshold","aborted":false,"willRetry":false}`)
	stats(`{"contextUsage":{"tokens":null,"contextWindow":200000,"percent":null}}`)
	if c := contexts(); len(c) != 1 || c[0] != nil {
		t.Fatalf("a compaction did not publish the context unknown: %+v", c)
	}
	f.feed(assistantEnd("hi", "stop", ""))
	c := f.one("get_session_stats")
	f.feed(response(c.ID, "get_session_stats", false, ""))
	if len(f.errs) != 1 || len(contexts()) != 0 {
		t.Fatalf("a refused call: errors %v", f.errs)
	}
}

// A process's first stats answer is published even when unknown, so a resumed
// session clears the figure an earlier process left; repeats are not.
func TestFirstUnknownContextIsPublished(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	for range 2 {
		f.feed(`{"type":"compaction_start","reason":"threshold"}`, `{"type":"compaction_end","reason":"threshold","aborted":false,"willRetry":false}`)
		c := f.one("get_session_stats")
		f.feed(response(c.ID, "get_session_stats", true, `{"contextUsage":{"tokens":null,"contextWindow":200000,"percent":null}}`))
	}
	if len(f.updates) != 1 || f.updates[0].Type != agent.UpdateContext || f.updates[0].Context != nil {
		t.Fatalf("expected one bare context update: %+v", f.updates)
	}
}

// The subscription usage Ox's extension forwards is published shortest window
// first, leaving out windows without a length or reset time, and only when it
// changes. The package's own status entry is ignored.
func TestUsageIsPublished(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	status := func(key, text string) {
		f.t.Helper()
		r, _ := json.Marshal(map[string]string{"type": "extension_ui_request", "id": "u", "method": "setStatus", "statusKey": key, "statusText": text})
		f.feed(string(r))
	}
	usage := func() [][]agent.UsageWindow {
		var u [][]agent.UsageWindow
		for _, update := range f.updates {
			if update.Type == agent.UpdateUsage {
				u = append(u, update.Usage)
			}
		}
		f.updates = nil
		return u
	}
	ready := `{"v":1,"status":"ready","providerId":"opencode-go","capturedAt":1,"displayMode":"remaining","windows":[` +
		`{"kind":"weekly","label":"1w","remainingPercent":94,"usedPercent":6,"displayPercent":94,"windowMinutes":10080,"resetsAt":1800000000},` +
		`{"kind":"rolling","label":"5h","remainingPercent":99.5,"usedPercent":0.5,"displayPercent":99.5,"windowMinutes":300,"resetsAt":1700000000},` +
		`{"kind":"quota","label":"quota","remainingPercent":50,"usedPercent":50,"displayPercent":50}]}`
	status("subscription-usage", "5h 100% ↻4h1m")
	status("ox:usage", ready)
	want := []agent.UsageWindow{
		{IntervalSeconds: 18000, UsedPercent: 0.5, ResetsAt: time.Unix(1700000000, 0)},
		{IntervalSeconds: 604800, UsedPercent: 6, ResetsAt: time.Unix(1800000000, 0)},
	}
	if u := usage(); len(u) != 1 || !slices.Equal(u[0], want) {
		t.Fatalf("the status published %+v, not %+v", u, want)
	}
	status("ox:usage", ready)
	if u := usage(); len(u) != 0 {
		t.Fatalf("unchanged usage was published: %+v", u)
	}
	status("ox:usage", `{"v":1,"status":"ready","windows":[{"kind":"quota","usedPercent":50}]}`)
	if u := usage(); len(u) != 0 || len(f.errs) != 0 {
		t.Fatalf("usage without a window Ox can show: published %+v, errors %v", u, f.errs)
	}
}

// An interrupt of an idle agent, or one whose inputs Pi has not been sent,
// ends at once.
func TestInterruptWithNothingSent(t *testing.T) {
	f := newFixture(t, nil)
	f.send("held")
	ended := 0
	endCalls := func() { ended++ }
	stopped := false
	f.a.Interrupt(endCalls, func(error) { stopped = true })
	if ended != 1 || !stopped || len(f.a.Snapshot().Queued) != 0 {
		t.Fatalf("endCalls %d, stopped %v, queued %+v", ended, stopped, f.a.Snapshot().Queued)
	}
	f.ready()
	if c := f.written(); len(c) != 0 {
		t.Errorf("the agent wrote %v", types(c))
	}
	stopped = false
	f.a.Interrupt(endCalls, func(error) { stopped = true })
	if ended != 2 || !stopped {
		t.Error("an idle interrupt did not end at once")
	}
}

// An interrupt waits for Pi to answer the prompt in flight, then drops Pi's
// queued inputs and aborts the run. Inputs sent meanwhile are written once
// Pi has answered the abort.
func TestInterruptWithQueuedSteers(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.send("b")
	f.feed(boundary)
	steer := f.one("prompt")
	f.send("c")
	stops := 0
	var ended []int
	interrupt := func(n int) { f.a.Interrupt(func() { ended = append(ended, n) }, func(error) { stops++ }) }
	interrupt(1)
	if len(ended) != 0 {
		t.Errorf("ended calls %v before Pi answered the steer", ended)
	}
	f.wantKinds("prompt_queued b", "prompt_queued c", "prompt_cancelled c")
	if c := f.written(); len(c) != 0 {
		t.Fatalf("the agent wrote %v before Pi answered the prompt", types(c))
	}
	interrupt(2)
	if len(ended) != 0 {
		t.Errorf("repeated interrupt ended calls %v before Pi answered the steer", ended)
	}
	f.feed(response(steer.ID, "prompt", true, `{"disposition":"queued"}`))
	clear := f.one("clear_queue")
	if len(ended) != 0 {
		t.Errorf("ended calls %v before Pi answered clear_queue", ended)
	}
	f.feed(response(clear.ID, "clear_queue", true, ""))
	commands := f.these("extension_ui_response", "abort")
	if commands[0].ID != "step" {
		t.Fatal(commands)
	}
	abort := commands[1]
	if !slices.Equal(ended, []int{1, 2}) {
		t.Fatalf("calls ended once Pi cleared its queue: %v", ended)
	}
	interrupt(3)
	if !slices.Equal(ended, []int{1, 2, 3}) {
		t.Errorf("interrupt after clear_queue left calls waiting: %v", ended)
	}
	f.send("d")
	f.feed(
		`{"type":"tool_execution_end","toolCallId":"t1","toolName":"bash","result":{"content":[{"type":"text","text":"The turn was stopped"}]},"isError":true}`,
		assistantEnd("", "aborted", ""), abortSettled,
	)
	if stops != 0 {
		t.Fatal("the interrupt ended before Pi answered abort")
	}
	f.feed(response(abort.ID, "abort", true, ""))
	if stops != 3 {
		t.Errorf("%d of 3 interrupts ended", stops)
	}
	f.wantKinds("prompt_queued d", "result a", "prompt_cancelled b")
	if next := f.these("get_session_stats", "prompt")[1]; next.Message != "d" {
		t.Errorf("after the interrupt the agent wrote %+v", next)
	}
	if f.updates = nil; f.a.Snapshot().State != agent.StateRunning {
		t.Errorf("state %s while d waits", f.a.Snapshot().State)
	}
}

func TestInterruptBeforeBoundaryRefusesApproval(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(toolCall("x", "bash", `{"command":"make"}`))
	f.send("b")
	f.these()
	f.a.Interrupt(func() {}, func(error) {})
	if err := f.a.Approve("x", agent.Allow{}); err == nil || err.Error() != "turn is stopping" {
		t.Errorf("Approve: got %v, want turn is stopping", err)
	}
	if len(f.a.Snapshot().Queued) != 0 {
		t.Fatal("kept the unwritten steer")
	}
	clear := f.one("clear_queue")
	f.feed(response(clear.ID, "clear_queue", true, ""))
	if c := f.these("extension_ui_response", "abort")[0]; !c.Cancelled || c.ID != "x" {
		t.Errorf("the dialog was answered %+v", c)
	}
}

func TestInterruptControlFailure(t *testing.T) {
	for _, failure := range []string{"clear_queue", "abort", "write"} {
		t.Run(failure, func(t *testing.T) {
			f := newFixture(t, nil)
			f.running()
			if failure == "write" {
				r, w := io.Pipe()
				r.Close()
				defer w.Close()
				f.a.stdin = json.NewEncoder(w)
			}
			ended, stops := 0, 0
			f.a.Interrupt(func() { ended++ }, func(error) {
				if ended != 1 {
					t.Errorf("endCalls at interrupt completion: %d, want 1", ended)
				}
				stops++
			})
			if failure != "write" {
				f.send("later")
				clear := f.one("clear_queue")
				f.feed(response(clear.ID, "clear_queue", failure == "abort", ""))
				if failure == "abort" {
					abort := f.one("abort")
					f.feed(response(abort.ID, "abort", false, ""))
				}
			}
			if !f.a.Exited() || f.terminated != 1 || stops != 1 || ended != 1 || !slices.ContainsFunc(f.updates, func(u agent.Update) bool { return u.Type == agent.UpdateExited && strings.Contains(u.Error, failure) }) {
				t.Fatalf("failed %s: %+v", failure, f.updates)
			}
			f.these()
		})
	}
}

// Interrupting a manual compaction drops later inputs and waits for both
// the command's result and Pi's abort response.
func TestInterruptCompact(t *testing.T) {
	for _, ending := range []string{"abort", "refusal", "exit"} {
		t.Run(ending, func(t *testing.T) {
			f := newFixture(t, nil)
			f.ready()
			f.builtin("compact", agent.Compact, "")
			c := f.one("compact")
			f.send("drop")
			ended, stops := 0, 0
			f.a.Interrupt(func() { ended++ }, func(error) { stops++ })
			if ended != 1 {
				t.Fatal("interrupting compaction did not end pending calls at once")
			}
			abort := f.one("abort")
			f.feed(toolCall("late", "bash", `{"command":"make"}`))
			if c := f.one("extension_ui_response"); !c.Cancelled || c.ID != "late" {
				t.Fatalf("late dialog %+v", c)
			}
			f.send("later")
			f.feed(response(c.ID, "compact", false, ""))
			stats := f.one("get_session_stats")
			f.feed(response(stats.ID, "get_session_stats", true, "{}"))
			f.these()
			if stops != 0 {
				t.Fatal("interrupt finished before abort")
			}
			if ending != "abort" {
				f.kinds()
				if ending == "exit" {
					f.a.Handle(process.Exit{Err: errors.New("signal: terminated")})
				} else {
					f.feed(response(abort.ID, "abort", false, ""))
					if !slices.ContainsFunc(f.updates, func(u agent.Update) bool { return u.Error == "pi refused abort: refused" }) {
						t.Fatal(f.updates)
					}
				}
				if !f.a.Exited() || stops != 1 || len(f.a.Snapshot().Queued) != 0 {
					t.Fatalf("exit: exited %v, callbacks %d, queued %v", f.a.Exited(), stops, f.a.Snapshot().Queued)
				}
				f.wantKinds("prompt_cancelled later", "exited compact")
				f.these()
				return
			}
			f.feed(response(abort.ID, "abort", true, ""))
			if stops != 1 {
				t.Fatalf("interrupt callbacks: %d", stops)
			}
			if next := f.one("prompt"); next.Message != "later" {
				t.Fatalf("next prompt %+v", next)
			}
			var results []agent.Update
			for _, u := range f.updates {
				if u.Type == agent.UpdateResult {
					results = append(results, u)
				}
			}
			if len(results) != 1 || results[0].MessageID != "compact" || !results[0].Result.Interrupted {
				t.Fatalf("results %+v", results)
			}
		})
	}
}

// During an interrupt, a call that finishes on its own keeps its result, and a
// call the interrupt stopped has none.
func TestInterruptKeepsFinishedToolResults(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.a.Interrupt(func() {}, func(error) {})
	f.written()
	f.feed(
		`{"type":"tool_execution_end","toolCallId":"t1","toolName":"bash","result":{"content":[{"type":"text","text":"built"}]},"isError":false}`,
		`{"type":"tool_execution_end","toolCallId":"t2","toolName":"bash","result":{"content":[{"type":"text","text":"The turn was stopped"}]},"isError":true}`,
	)
	if len(f.updates) != 1 || f.updates[0].Type != agent.UpdateToolResult || f.updates[0].ToolUseID != "t1" || f.updates[0].Result.Text != "built" {
		t.Errorf("published %+v, want t1's result alone", f.updates)
	}
}

// An interrupt refuses answers to pending approvals and cancels any new
// tool call dialog without asking, so Pi can answer the abort.
func TestInterruptCancelsLateToolCalls(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(toolCall("first", "bash", `{"command":"make"}`))
	f.written()
	stopped := false
	ended := 0
	f.a.Interrupt(func() { ended++ }, func(error) { stopped = true })
	clear := f.one("clear_queue")
	if ended != 0 {
		t.Error("ended pending calls before Pi answered clear_queue")
	}
	f.kinds()
	if err := f.a.Approve("first", agent.Allow{}); err == nil || err.Error() != "turn is stopping" {
		t.Errorf("Approve: got %v, want turn is stopping", err)
	}
	f.these()
	f.wantKinds()
	if !f.asked("first") {
		t.Error("the approval was withdrawn before Pi cleared its queue")
	}
	f.feed(response(clear.ID, "clear_queue", true, ""))
	if ended != 1 {
		t.Errorf("endCalls after clear_queue: %d, want 1", ended)
	}
	commands := f.written()
	if !slices.Equal(types(commands), []string{"extension_ui_response", "abort"}) || !commands[0].Cancelled || commands[0].ID != "first" {
		t.Fatalf("the interrupt wrote %+v", commands)
	}
	f.kinds()
	f.feed(toolCall("second", "bash", `{"command":"make test"}`))
	if c := f.one("extension_ui_response"); c.ID != "second" || !c.Cancelled {
		t.Errorf("the late dialog was answered %+v", c)
	}
	if len(f.a.Snapshot().Approvals) != 0 {
		t.Errorf("the late dialog became an approval: %+v", f.a.Snapshot().Approvals)
	}
	f.feed(assistantEnd("", "aborted", ""), abortSettled, response(commands[1].ID, "abort", true, ""))
	f.wantKinds("result a", "state idle a")
	if !stopped || !f.a.Idle() {
		t.Errorf("after Pi answered abort: stopped %v, idle %v", stopped, f.a.Idle())
	}
}

// A model and effort change selects the model, then the level, then reads
// Pi's state back; a mismatch fails the change.
func TestConfigure(t *testing.T) {
	f := newFixture(t, nil)
	f.ready()
	var err error
	f.a.Configure(agent.ModelEffort{Model: "missing"}, func(e error) { err = e })
	if err == nil || err.Error() != `pi model "missing" is not provider/model` || !f.a.Idle() || len(f.configured) != 0 {
		t.Fatalf("malformed model: %v, idle %v, configured %+v", err, f.a.Idle(), f.configured)
	}
	f.these()
	f.a.Configure(agent.ModelEffort{Model: "q/n/x", Effort: "high"}, func(e error) { err = e })
	c := f.one("set_model")
	if c.Provider != "q" || c.ModelID != "n/x" {
		t.Errorf("set_model %+v", c)
	}
	f.send("held")
	f.feed(response(c.ID, "set_model", true, "{}"))
	c = f.one("set_thinking_level")
	if c.Level != "high" {
		t.Errorf("set_thinking_level %+v", c)
	}
	f.feed(response(c.ID, "set_thinking_level", true, ""))
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("q/n/x", "high", "", 0)))
	if err != nil {
		t.Fatal(err)
	}
	if want := (agent.Settings{Model: "q/n/x", Effort: "high", PermissionMode: agent.Manual}); len(f.configured) != 1 || f.configured[0] != want {
		t.Errorf("configured %+v", f.configured)
	}
	if next := f.these("get_session_stats", "prompt")[1]; next.Message != "held" {
		t.Errorf("the held input was not written: %+v", next)
	}

	f = newFixture(t, nil)
	f.ready()
	f.a.Configure(agent.ModelEffort{Model: "p/m", Effort: "xhigh"}, func(e error) { err = e })
	c = f.one("set_thinking_level")
	f.feed(response(c.ID, "set_thinking_level", true, ""))
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "high", "", 0)))
	if err == nil || err.Error() != "pi selected thinking level high instead of xhigh" {
		t.Errorf("a clamped level: %v", err)
	}
	if want := (agent.Settings{Model: "p/m", Effort: "high", PermissionMode: agent.Manual}); len(f.configured) != 1 || f.configured[0] != want {
		t.Errorf("configured %+v", f.configured)
	}
}

// A permission mode set during a run applies to Pi's next tool call.
func TestPermissionModeAppliesMidRun(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.a.SetPermissionMode(agent.YOLO)
	if len(f.written()) != 0 || len(f.configured) != 1 || f.configured[0].PermissionMode != agent.YOLO {
		t.Fatalf("a permission mode change wrote to Pi or was not reported: %+v", f.configured)
	}
	f.feed(toolCall("rm", "bash", `{"command":"rm -rf build"}`))
	if !f.allowed("rm") {
		t.Error("YOLO set mid-run did not allow the next call")
	}
}

// A new conversation becomes resumable at its first message, under Pi's
// session file.
func TestResumable(t *testing.T) {
	f := newFixture(t, nil)
	f.running()
	f.feed(`{"type":"message_end","message":{"role":"user","content":"a"}}`, assistantEnd("ok", "stop", ""))
	if !slices.Equal(f.resumable, []string{"/sessions/s.jsonl"}) {
		t.Errorf("resumable %q", f.resumable)
	}
}

// A cancelled or refused clear leaves the working conversation alone. A
// successful switch invalidates its token before any further RPC; the new
// file becomes resumable at its first message, and current settings survive.
func TestClearReplacesConversation(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) { o.Resume = "/sessions/old.jsonl" })
	c := f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/old.jsonl", 3)))
	for _, reply := range []struct {
		success bool
		data    string
	}{{true, `{"cancelled":true}`}, {false, ""}} {
		f.builtin("clear", agent.Clear, "")
		c = f.one("new_session")
		f.feed(response(c.ID, "new_session", reply.success, reply.data))
		f.these()
		if len(f.resumable) != 0 || !f.a.Idle() {
			t.Fatalf("refused clear: tokens %v, idle %v", f.resumable, f.a.Idle())
		}
		var result *agent.Result
		for _, u := range f.updates {
			if u.Type == agent.UpdateResult && u.MessageID == "clear" {
				result = u.Result
			}
		}
		if result == nil || !result.IsError {
			t.Fatalf("refused clear result %+v", result)
		}
		f.kinds()
	}
	f.a.Configure(agent.ModelEffort{Model: "q/n", Effort: "high"}, func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	})
	c = f.one("set_model")
	f.feed(response(c.ID, "set_model", true, "{}"))
	c = f.one("set_thinking_level")
	f.feed(response(c.ID, "set_thinking_level", true, ""))
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("q/n", "high", "/sessions/old.jsonl", 3)))
	c = f.one("get_session_stats")
	f.feed(response(c.ID, "get_session_stats", true, `{"contextUsage":{"tokens":500,"contextWindow":200000}}`))
	f.kinds()
	f.builtin("clear", agent.Clear, "")
	c = f.one("new_session")
	f.send("later")
	f.feed(response(c.ID, "new_session", true, `{"cancelled":false}`))
	if !slices.Equal(f.resumable, []string{""}) {
		t.Fatalf("tokens after switch %v", f.resumable)
	}
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/new.jsonl", 0)))
	c = f.one("set_model")
	if c.Provider != "q" || c.ModelID != "n" {
		t.Fatalf("restored model %+v", c)
	}
	f.feed(response(c.ID, "set_model", true, "{}"))
	c = f.one("set_thinking_level")
	if c.Level != "high" {
		t.Fatalf("restored level %+v", c)
	}
	f.feed(response(c.ID, "set_thinking_level", true, ""))
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("q/n", "high", "/sessions/new.jsonl", 0)))
	c = f.one("get_session_stats")
	f.feed(response(c.ID, "get_session_stats", true, `{"contextUsage":{"tokens":0,"contextWindow":200000}}`))
	if !slices.Equal(f.resumable, []string{""}) {
		t.Fatalf("empty conversation announced as resumable: %v", f.resumable)
	}
	if !slices.ContainsFunc(f.updates, func(u agent.Update) bool {
		return u.Type == agent.UpdateResult && u.MessageID == "clear" && !u.Result.IsError
	}) {
		t.Fatalf("clear result absent: %+v", f.updates)
	}
	if !slices.ContainsFunc(f.updates, func(u agent.Update) bool {
		return u.Type == agent.UpdateContext && u.Context != nil && u.Context.Tokens == 0
	}) {
		t.Fatalf("context not refreshed: %+v", f.updates)
	}
	c = f.one("prompt")
	if c.Message != "later" {
		t.Fatalf("later prompt %+v", c)
	}
	f.feed(response(c.ID, "prompt", true, `{"disposition":"started"}`), agentStart, userMessage, `{"type":"message_end","message":{"role":"user","content":"later"}}`)
	if !slices.Equal(f.resumable, []string{"", "/sessions/new.jsonl"}) {
		t.Fatalf("new conversation token %v", f.resumable)
	}
}

// A forked conversation becomes resumable at its next message, under the
// fork's session file.
func TestForkResumable(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) { o.Resume = "/sessions/old.jsonl" })
	c := f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/fork.jsonl", 3)))
	f.send("a")
	pr := f.one("prompt")
	f.feed(response(pr.ID, "prompt", true, `{"disposition":"started"}`), agentStart, userMessage, assistantEnd("ok", "stop", ""))
	if !slices.Equal(f.resumable, []string{"/sessions/fork.jsonl"}) {
		t.Errorf("resumable %q", f.resumable)
	}
}

// A resumed conversation that Pi does not have ends the agent with the lost
// conversation notice and cancels the held prompt. One Pi has resumes.
func TestLostConversation(t *testing.T) {
	f := newFixture(t, func(o *agent.Options) { o.Resume = "/sessions/gone.jsonl" })
	f.send("held")
	c := f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/gone.jsonl", 0)))
	if !slices.Equal(f.resumable, []string{""}) || !f.a.Exited() || f.terminated == 0 {
		t.Fatalf("resumable %q, exited %v", f.resumable, f.a.Exited())
	}
	f.wantKinds("prompt_queued held", "state running held", "prompt_cancelled held", "exited held")
	f = newFixture(t, func(o *agent.Options) { o.Resume = "/sessions/kept.jsonl" })
	c = f.one("get_state")
	f.feed(response(c.ID, "get_state", true, stateData("p/m", "low", "/sessions/kept.jsonl", 4)))
	f.send("a")
	pr := f.one("prompt")
	f.feed(response(pr.ID, "prompt", true, `{"disposition":"started"}`), agentStart, userMessage, assistantEnd("ok", "stop", ""))
	if f.a.Exited() || len(f.resumable) != 0 {
		t.Errorf("a resumed conversation: exited %v, resumable %q", f.a.Exited(), f.resumable)
	}
}
