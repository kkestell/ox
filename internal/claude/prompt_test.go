package claude

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
)

type recorder []agent.Update

func (r *recorder) record(update agent.Update) {
	*r = append(*r, update)
}

// kind describes an update by its type, message ID and state, each in its
// own place, so a value in the wrong field does not match.
func kind(updateType, messageID, state string) string {
	return updateType + "/" + messageID + "/" + state
}

// kinds describes updates, in order, as kind does.
func kinds(updates []agent.Update) []string {
	var described []string
	for _, u := range updates {
		described = append(described, kind(u.Type, u.MessageID, u.State))
	}
	return described
}

// ofType returns the updates of type kind, in order.
func ofType(updates []agent.Update, kind string) []agent.Update {
	return slices.DeleteFunc(slices.Clone(updates), func(u agent.Update) bool { return u.Type != kind })
}

// stopReply records how often an interrupt ended Ox tool calls and whether,
// when, and with what error the stop completed.
type stopReply struct {
	ended    int
	answered bool
	err      error
	after    int // number of updates when the stop completed
}

func interrupt(a *Agent, updates *recorder) *stopReply {
	r := &stopReply{}
	a.Interrupt(func() { r.ended++ }, func(err error) { r.answered, r.err, r.after = true, err, len(*updates) })
	return r
}

// testKill is how long a test agent's process has to exit once asked before
// it is killed.
const testKill = 500 * time.Millisecond

// testOptions are a test agent's options, which record its updates in
// updates.
func testOptions(updates *recorder) agent.Options {
	return agent.Options{MCP: agent.MCPServer{Name: "ox"}, OnUpdate: updates.record, OnConfigured: func(agent.Settings) {}, OnError: func(err error) { panic(err) }}
}

// startingAgent returns an agent that writes to input and runs proc, whose
// exit arrives on events, before Claude has answered initialize.
func startingAgent(input io.Writer, events chan agent.Event, proc *process.Process) (*Agent, *recorder) {
	updates := new(recorder)
	return newAgent(newWriter(input), events, make(chan struct{}), proc, testOptions(updates), testKill), updates
}

// agentWriting is a startingAgent that Claude has answered.
func agentWriting(input io.Writer, events chan agent.Event, proc *process.Process) (*Agent, *recorder) {
	a, updates := startingAgent(input, events, proc)
	a.Handle(initialized)
	return a, updates
}

// initialized is Claude's answer to initialize.
var initialized = message{Type: "control_response", Response: controlReply{Subtype: "success", RequestID: "initialize"}}

func testAgent() (*Agent, *bytes.Buffer, *recorder) {
	input := new(bytes.Buffer)
	a, updates := agentWriting(input, make(chan agent.Event), nil)
	return a, input, updates
}

// stoppableAgent is a testAgent whose process waits to be stopped and
// delivers its exit as Claude's does.
func stoppableAgent(t *testing.T) (*Agent, *bytes.Buffer, *recorder) {
	t.Helper()
	a, input, updates := stoppableStartingAgent(t)
	a.Handle(initialized)
	return a, input, updates
}

// stoppableStartingAgent is a stoppableAgent before Claude has answered
// initialize.
func stoppableStartingAgent(t *testing.T) (*Agent, *bytes.Buffer, *recorder) {
	t.Helper()
	return agentRunning(t, exec.Command("sleep", "60"))
}

// agentRunning is a starting testAgent whose process is cmd, started as
// Claude's is.
func agentRunning(t *testing.T, cmd *exec.Cmd) (*Agent, *bytes.Buffer, *recorder) {
	t.Helper()
	events := make(chan agent.Event, 1)
	proc, _, err := process.Start(cmd, "claude", "ox-session", parse, events, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill() })
	input := new(bytes.Buffer)
	a, updates := startingAgent(input, events, proc)
	return a, input, updates
}

// prompt is the user's prompt text as an input.
func prompt(text string) agent.Input {
	return agent.Input{MessageID: newUUID(), Text: text, Content: text}
}

func sendTestPrompt(a *Agent, text string) (string, error) {
	p := prompt(text)
	return p.MessageID, a.Send(p)
}

// promptingAgent returns an agent running a prompt Claude has taken, with
// its input and updates so far cleared.
func promptingAgent(t *testing.T) (*Agent, *bytes.Buffer, *recorder, string) {
	t.Helper()
	a, input, updates := testAgent()
	return a, input, updates, runPrompt(t, a, input, updates)
}

// runPrompt has a, which writes to input and records its updates in updates,
// run a prompt Claude has taken, clears its input and updates so far, and
// returns the prompt's ID.
func runPrompt(t *testing.T, a *Agent, input *bytes.Buffer, updates *recorder) string {
	t.Helper()
	id, err := sendTestPrompt(a, "hello")
	if err != nil {
		t.Fatal(err)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	output(t, a, `{"type":"system","subtype":"session_state_changed","state":"running"}`)
	input.Reset()
	*updates = nil
	return id
}

func output(t *testing.T, a *Agent, line string) {
	t.Helper()
	var m message
	if err := json.Unmarshal([]byte(line), &m); err != nil {
		t.Fatal(err)
	}
	a.Handle(m)
}

func state(t *testing.T, a *Agent, state string) {
	t.Helper()
	output(t, a, `{"type":"system","subtype":"session_state_changed","state":"`+state+`"}`)
}

// written returns the IDs of the prompts written to input, oldest first, and
// empties it.
func written(t *testing.T, input *bytes.Buffer) []string {
	t.Helper()
	var ids []string
	decoder := json.NewDecoder(input)
	for decoder.More() {
		var wire struct {
			Type string `json:"type"`
			UUID string `json:"uuid"`
		}
		if err := decoder.Decode(&wire); err != nil {
			t.Fatal(err)
		}
		if wire.Type == "user" {
			ids = append(ids, wire.UUID)
		}
	}
	input.Reset()
	return ids
}

// wrotePrompt decodes the one prompt written to input.
func wrotePrompt(t *testing.T, input *bytes.Buffer) (wire struct {
	UUID     string `json:"uuid"`
	Priority string `json:"priority"`
	Message  struct {
		Content string `json:"content"`
	} `json:"message"`
}) {
	t.Helper()
	if err := json.Unmarshal(input.Bytes(), &wire); err != nil {
		t.Fatalf("no single prompt written: %q: %v", input, err)
	}
	return wire
}

// queuedIDs returns the IDs of the inputs a reports untaken, oldest first.
func queuedIDs(a *Agent) []string {
	ids := []string{}
	for _, input := range a.Snapshot().Queued {
		ids = append(ids, input.MessageID)
	}
	return ids
}

func TestPromptReleasedAfterClaudeTakesIt(t *testing.T) {
	a, input, updates := testAgent()
	id, err := sendTestPrompt(a, "hello")
	if err != nil {
		t.Fatal(err)
	}
	var wire map[string]any
	if err := json.Unmarshal(input.Bytes(), &wire); err != nil || wire["uuid"] != id || wire["priority"] != "next" {
		t.Fatalf("prompt not written for steering under its ID: %s", input)
	}

	if !slices.Equal(kinds(*updates), []string{kind("prompt_queued", id, ""), kind("state", id, "running")}) || a.Snapshot().State != "running" {
		t.Fatalf("a written prompt was not published as queued and running: %+v", *updates)
	}
	*updates = nil

	state(t, a, "idle")
	if len(*updates) != 0 || a.Snapshot().State != "running" || !slices.Equal(queuedIDs(a), []string{id}) {
		t.Fatalf("idle before Claude took the prompt released it: %+v, %+v", a.Snapshot(), *updates)
	}
	input.Reset()
	stop := interrupt(a, updates)
	if stop.answered || !strings.Contains(input.String(), `"subtype":"interrupt"`) {
		t.Fatalf("an interrupt before Claude took the prompt was not sent, or answered before its turn ended: %+v, %q", stop, input.String())
	}

	// A turn Claude starts itself while the prompt waits is not the prompt's.
	output(t, a, `{"type":"command_lifecycle","command_uuid":"11111111-1111-4111-8111-111111111111","state":"started"}`)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"tick"}}}`)
	if stop.answered {
		t.Fatalf("the interrupt was answered before Claude reported idle: %+v", stop)
	}
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("text_delta", "", "")}) || a.Snapshot().State != "running" || !slices.Equal(queuedIDs(a), []string{id}) {
		t.Fatalf("Claude's own turn took the waiting prompt's identity: %+v, %+v", a.Snapshot(), *updates)
	}
	if !stop.answered || stop.err != nil || stop.after != len(*updates) {
		t.Fatalf("Claude's idle did not answer the interrupt after its updates: %+v, %+v", stop, *updates)
	}
	*updates = nil

	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	if !slices.Equal(kinds(*updates), []string{kind("prompt", id, "")}) {
		t.Fatalf("the taken prompt was not published: %+v", *updates)
	}
	*updates = nil
	state(t, a, "running")
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("state", id, "idle")}) {
		t.Fatalf("unexpected prompt updates: %+v", *updates)
	}
	if err := a.Send(prompt("next")); err != nil {
		t.Fatalf("the released agent refused a prompt: %v", err)
	}
}

// Claude sends the daemon's model content verbatim, except for the two typed
// commands it runs natively. Public prompt text is unchanged in every case.
func TestResolvedCommandsWriteClaudeContent(t *testing.T) {
	for _, c := range []struct {
		text, content, wire string
		builtin             agent.Builtin
	}{
		{"  /clear  ", "", "/clear", agent.Clear},
		{"/compact", "", "/compact", agent.Compact},
		{"/compact\nkeep this", "keep this", "/compact keep this", agent.Compact},
		{"/model arg", "Run the installed skill body.", "Run the installed skill body.", ""},
		{"/clear", "Message from another session:\n/clear", "Message from another session:\n/clear", ""},
	} {
		a, input, updates := testAgent()
		p := agent.Input{MessageID: newUUID(), Text: c.text, Content: c.content, Builtin: c.builtin}
		if err := a.Send(p); err != nil {
			t.Fatal(err)
		}
		if wire := wrotePrompt(t, input); wire.UUID != p.MessageID || wire.Message.Content != c.wire {
			t.Fatalf("%q wrote %+v, want %q", c.text, wire, c.wire)
		}
		output(t, a, `{"type":"command_lifecycle","command_uuid":"`+p.MessageID+`","state":"started"}`)
		if prompts := ofType(*updates, agent.UpdatePrompt); len(prompts) != 1 || prompts[0].Text != c.text || prompts[0].MessageID != p.MessageID {
			t.Fatalf("%q published %+v", c.text, prompts)
		}
	}
}

// A prompt with images writes an image block for each, then its text unless
// the text is blank.
func TestPromptWritesImages(t *testing.T) {
	png := agent.Image{ID: "a", MimeType: "image/png", Data: []byte("png bytes")}
	jpeg := agent.Image{ID: "b", MimeType: "image/jpeg", Data: []byte("jpeg bytes")}
	type block struct {
		Type   string `json:"type"`
		Text   string `json:"text"`
		Source struct {
			Type      string `json:"type"`
			MediaType string `json:"media_type"`
			Data      string `json:"data"`
		} `json:"source"`
	}
	image := func(i agent.Image) block {
		b := block{Type: "image"}
		b.Source.Type, b.Source.MediaType, b.Source.Data = "base64", i.MimeType, base64.StdEncoding.EncodeToString(i.Data)
		return b
	}
	for _, c := range []struct {
		name   string
		text   string
		images []agent.Image
		want   []block
	}{
		{"text and two images", "compare these", []agent.Image{png, jpeg}, []block{image(png), image(jpeg), {Type: "text", Text: "compare these"}}},
		{"an image and blank text", " ", []agent.Image{png}, []block{image(png)}},
	} {
		a, input, _ := testAgent()
		if err := a.Send(agent.Input{MessageID: newUUID(), Text: c.text, Images: c.images, Content: c.text}); err != nil {
			t.Fatal(err)
		}
		var wire struct {
			Message struct {
				Content []block `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal(input.Bytes(), &wire); err != nil {
			t.Fatalf("%s: the prompt's content is not blocks: %s: %v", c.name, input, err)
		}
		if !reflect.DeepEqual(wire.Message.Content, c.want) {
			t.Errorf("%s: wrote %+v, want %+v", c.name, wire.Message.Content, c.want)
		}
	}
}

func TestPromptSentWhileClaudeWorks(t *testing.T) {
	a, input, updates, first := promptingAgent(t)
	steer := agent.Input{MessageID: newUUID(), Text: "steer", From: "other", FromLabel: "Other", Content: "wrapped steer"}
	id := steer.MessageID
	if err := a.Send(steer); err != nil {
		t.Fatal(err)
	}
	if wire := wrotePrompt(t, input); wire.UUID != id || wire.Priority != "next" || wire.Message.Content != "wrapped steer" {
		t.Fatalf("prompt not written for steering under its ID with its content: %s", input)
	}
	input.Reset()
	if !slices.Equal(kinds(*updates), []string{kind("prompt_queued", id, "")}) {
		t.Fatalf("a prompt sent while Claude works was not published as queued: %+v", *updates)
	}
	if q := ofType(*updates, "prompt_queued")[0]; q.Text != "steer" || q.From != "other" || q.FromLabel != "Other" {
		t.Fatalf("prompt_queued lost the input's text or attribution: %+v", q)
	}
	*updates = nil

	// Claude queues every frame before reporting any uptake.
	held := prompt("again")
	message := agent.Input{MessageID: newUUID(), Text: "note", From: "third", FromLabel: "Third", Content: "wrapped note"}
	for _, in := range []agent.Input{held, message} {
		if err := a.Send(in); err != nil {
			t.Fatalf("an input behind an untaken one was refused: %v", err)
		}
	}
	if !slices.Equal(kinds(*updates), []string{kind("prompt_queued", held.MessageID, ""), kind("prompt_queued", message.MessageID, "")}) ||
		ofType(*updates, "prompt_queued")[1].From != "third" || !slices.Equal(written(t, input), []string{held.MessageID, message.MessageID}) {
		t.Fatalf("inputs behind an untaken one were not written and announced once each: %+v, %q", *updates, input)
	}
	if queued := a.Snapshot().Queued; !reflect.DeepEqual(queued, []agent.Input{steer, held, message}) {
		t.Fatalf("the snapshot does not report every untaken input in order: %+v", queued)
	}
	*updates = nil

	output(t, a, `{"type":"control_request","request_id":"request","request":{"subtype":"can_use_tool"}}`)
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("state", first, "requires_action"), kind("approval", first, ""), kind("approval_cancelled", first, ""), kind("state", first, "running")}) || len(a.Snapshot().Queued) != 3 {
		t.Fatalf("a stale idle released a queued prompt or left it idle: %+v", *updates)
	}
	*updates = nil

	state(t, a, "running")
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"steered"}}}`)
	if !slices.Equal(kinds(*updates), []string{kind("prompt", id, ""), kind("text_delta", id, "")}) {
		t.Fatalf("the taken prompt did not take over the turn: %+v", *updates)
	}
	if p := ofType(*updates, "prompt")[0]; p.Text != "steer" || p.From != "other" || p.FromLabel != "Other" {
		t.Fatalf("prompt lost the input's text or attribution: %+v", p)
	}
	if ids := written(t, input); len(ids) != 0 || !slices.Equal(queuedIDs(a), []string{held.MessageID, message.MessageID}) {
		t.Fatalf("first uptake rewrote or released a later input: %v, %v", ids, queuedIDs(a))
	}
	*updates = nil
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+held.MessageID+`","state":"started"}`)
	if ids := written(t, input); !slices.Equal(kinds(*updates), []string{kind("prompt", held.MessageID, "")}) ||
		len(ids) != 0 || !slices.Equal(queuedIDs(a), []string{message.MessageID}) {
		t.Fatalf("second uptake rewrote or released the third input: %v, %+v", ids, *updates)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+message.MessageID+`","state":"started"}`)
	if ids := written(t, input); len(ids) != 0 || len(a.Snapshot().Queued) != 0 {
		t.Fatalf("taking the last input wrote %v or left %+v", ids, a.Snapshot().Queued)
	}
	*updates = nil

	last, err := sendTestPrompt(a, "more")
	if err != nil {
		t.Fatalf("a prompt was refused once Claude took the queued ones: %v", err)
	}
	if ids := written(t, input); !slices.Equal(ids, []string{last}) {
		t.Fatalf("a prompt with nothing untaken was not written at once: %v", ids)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+last+`","state":"started"}`)
	output(t, a, `{"type":"result","subtype":"success","result":"done"}`)
	state(t, a, "idle")
	if got := kinds(*updates); len(got) == 0 || got[len(got)-1] != kind("state", last, "idle") || last == first {
		t.Fatalf("the release does not name the latest taken prompt: %+v", *updates)
	}

	// Claude's own turn has no client prompt to hold the agent.
	a, _, updates = testAgent()
	state(t, a, "running")
	*updates = nil
	own := prompt("steer")
	if err := a.Send(own); err != nil || !slices.Equal(kinds(*updates), []string{kind("prompt_queued", own.MessageID, "")}) {
		t.Fatalf("a prompt sent during Claude's own turn changed the state: %v, %+v", err, *updates)
	}

}

func TestBuiltinSeparatesClaudeFrames(t *testing.T) {
	a, input, _, _ := promptingAgent(t)
	var ids []string
	for _, in := range []agent.Input{prompt("first"), {MessageID: newUUID(), Builtin: agent.Compact, Content: "keep names"}, prompt("second"), prompt("third")} {
		if err := a.Send(in); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, in.MessageID)
	}
	if got := written(t, input); !slices.Equal(got, ids[:1]) {
		t.Fatal(got)
	}
	start := func(id string) {
		output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	}
	start(ids[0])
	cmd := wrotePrompt(t, input)
	if cmd.UUID != ids[1] || cmd.Message.Content != "/compact keep names" {
		t.Fatal(cmd)
	}
	input.Reset()
	start(cmd.UUID)
	if got := written(t, input); !slices.Equal(got, ids[2:]) {
		t.Fatal(got)
	}
}

func TestStopDropsQueuedPrompt(t *testing.T) {
	a, input, updates, first := promptingAgent(t)
	id, err := sendTestPrompt(a, "steer")
	if err != nil {
		t.Fatal(err)
	}
	second, err := sendTestPrompt(a, "second")
	if err != nil {
		t.Fatal(err)
	}
	held := []agent.Input{{MessageID: newUUID(), Builtin: agent.Clear}, prompt("two")}
	for _, in := range held {
		if err := a.Send(in); err != nil {
			t.Fatal(err)
		}
	}
	input.Reset()
	*updates = nil
	stop := interrupt(a, updates)
	if stop.ended != 0 || stop.answered || !strings.Contains(input.String(), `"cancel_queued":true`) {
		t.Fatalf("an interrupt did not ask Claude to drop the written prompt, or answered calls or Stop at once: %+v, %q", stop, input)
	}
	requestID := controlRequestID(t, input)
	if !cancelled(*updates, []string{held[0].MessageID, held[1].MessageID}) || !slices.Equal(queuedIDs(a), []string{id, second}) {
		t.Fatalf("an interrupt did not drop the held inputs at once, oldest first: %+v, %v", *updates, queuedIDs(a))
	}
	for _, u := range ofType(*updates, "prompt_cancelled") {
		if !u.Interrupted {
			t.Fatalf("the held inputs an interrupt dropped are not marked interrupted: %+v", *updates)
		}
	}
	*updates = nil
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"cancelled"}`)
	if stop.ended != 0 {
		t.Fatalf("cancelling the queued prompt answered tool calls before the interrupt response: %+v", stop)
	}
	if !slices.Equal(kinds(*updates), []string{kind("prompt_cancelled", id, "")}) || ofType(*updates, "prompt_cancelled")[0].Text != "steer" {
		t.Fatalf("the dropped prompt was not published: %+v", *updates)
	}
	if u := ofType(*updates, "prompt_cancelled")[0]; !u.Interrupted {
		t.Fatalf("the written prompt Claude cancelled is not marked interrupted: %+v", u)
	}
	*updates = nil
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+second+`","state":"cancelled"}`)
	if !cancelled(*updates, []string{second}) || len(a.Snapshot().Queued) != 0 {
		t.Fatal(*updates)
	}
	acknowledge(t, a, "unrelated", "success")
	if stop.ended != 0 {
		t.Fatalf("an unrelated response answered the interrupted tool calls: %+v", stop)
	}
	acknowledge(t, a, requestID, "success")
	if stop.ended != 1 || stop.answered {
		t.Fatalf("the interrupt response did not answer tool calls alone: %+v", stop)
	}
	output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools"}`)
	*updates = nil
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+first+`","state":"cancelled"}`)
	if len(*updates) != 0 || stop.ended != 1 {
		t.Fatalf("cancelling the taken prompt published updates or answered calls again: %+v, %+v", *updates, stop)
	}
	state(t, a, "idle")
	if stop.ended != 1 || !stop.answered || stop.err != nil {
		t.Fatalf("idle did not complete Stop without answering tool calls again: %+v", stop)
	}
	if !slices.Equal(kinds(*updates), []string{kind("state", second, "idle")}) {
		t.Fatalf("the release did not name the last written prompt %s rather than %s: %+v", second, first, *updates)
	}
	input.Reset()
	next, err := sendTestPrompt(a, "next")
	if ids := written(t, input); err != nil || !slices.Equal(ids, []string{next}) {
		t.Fatalf("idle did not release the agent after the dropped prompt: %v, %v", err, ids)
	}

	// An input sent after the interrupt waits for idle.
	a, input, updates, _ = promptingAgent(t)
	if id, err = sendTestPrompt(a, "steer"); err != nil {
		t.Fatal(err)
	}
	stop = interrupt(a, updates)
	input.Reset()
	late, err := sendTestPrompt(a, "late")
	if err != nil || input.Len() != 0 {
		t.Fatalf("an input sent before Claude dropped the written one was written: %v, %q", err, input)
	}
	*updates = nil
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"cancelled"}`)
	if ids := written(t, input); !cancelled(*updates, []string{id}) || len(ids) != 0 || !slices.Equal(queuedIDs(a), []string{late}) {
		t.Fatalf("cancellation released the input sent after the interrupt: %v, %+v", ids, *updates)
	}
	output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools"}`)
	if stop.answered {
		t.Fatalf("the interrupt was answered at the stopped turn's result: %+v", stop)
	}
	state(t, a, "idle")
	if !slices.Equal(written(t, input), []string{late}) || !stop.answered || stop.err != nil || stop.after != len(*updates) {
		t.Fatalf("idle did not release the next input and answer the interrupt: %+v, %+v", stop, *updates)
	}

	a, input, updates, first = promptingAgent(t)
	if stop := interrupt(a, updates); stop.answered || !strings.Contains(input.String(), `"subtype":"interrupt"`) || strings.Contains(input.String(), "cancel_queued") {
		t.Fatalf("an interrupt with nothing queued changed: %+v, %q", stop, input.String())
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+first+`","state":"cancelled"}`)
	if len(*updates) != 0 {
		t.Fatalf("cancelling the taken prompt with nothing queued published updates: %+v", *updates)
	}
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("state", first, "idle")}) {
		t.Fatalf("the release did not name the interrupted prompt %s: %+v", first, *updates)
	}

	// Each interrupt ends only its own calls, even when responses arrive
	// out of order or Claude refuses an interrupt.
	a, input, updates, _ = promptingAgent(t)
	stop = interrupt(a, updates)
	one := controlRequestID(t, input)
	secondStop := interrupt(a, updates)
	two := controlRequestID(t, input)
	if stop.ended != 0 || secondStop.ended != 0 {
		t.Fatalf("interrupts answered tool calls before Claude replied: %+v, %+v", stop, secondStop)
	}
	acknowledge(t, a, two, "success")
	if stop.ended != 0 || secondStop.ended != 1 {
		t.Fatalf("the second response did not answer only the second interrupt's calls: %+v, %+v", stop, secondStop)
	}
	acknowledge(t, a, one, "success")
	acknowledge(t, a, two, "success")
	if stop.ended != 1 || secondStop.ended != 1 {
		t.Fatalf("the replies did not answer each interrupt's calls exactly once: %+v, %+v", stop, secondStop)
	}
	var reported []error
	a.onError = func(err error) { reported = append(reported, err) }
	refused := interrupt(a, updates)
	acknowledge(t, a, controlRequestID(t, input), "error")
	if refused.ended != 1 || refused.answered || len(reported) != 1 || reported[0].Error() != "Claude refused interrupt (error): refused" {
		t.Fatalf("a refused interrupt did not answer its calls, report an error, and keep waiting for idle: %+v, %v", refused, reported)
	}
	state(t, a, "idle")
	if !refused.answered || refused.err != nil || refused.ended != 1 {
		t.Fatalf("idle did not complete the refused interrupt without answering its calls again: %+v", refused)
	}

	// Claude can take the written prompt after the interrupt, only to stop
	// it, which does not end the stopped turn.
	a, _, updates = testAgent()
	if id, err = sendTestPrompt(a, "hello"); err != nil {
		t.Fatal(err)
	}
	stop = interrupt(a, updates)
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}`)
	if stop.answered {
		t.Fatalf("taking the interrupted prompt answered the interrupt: %+v", stop)
	}
	state(t, a, "idle")
	if !stop.answered || stop.after != len(*updates) {
		t.Fatalf("idle did not answer the interrupt after its update: %+v, %+v", stop, *updates)
	}

	a, _, updates = stoppableAgent(t)
	ids := sendHeld(t, a)
	*updates = nil
	a.Stop()
	if !slices.Equal(kinds(*updates), []string{kind("prompt_cancelled", ids[0], ""), kind("prompt_cancelled", ids[1], ""), kind("exited", ids[1], "")}) ||
		ofType(*updates, "prompt_cancelled")[0].Text != "hello" || ofType(*updates, "exited")[0].Error != "Claude was stopped" {
		t.Fatalf("a stop did not drop the untaken inputs oldest first and name the latest one: %+v", *updates)
	}
	if queued := a.Snapshot().Queued; len(queued) != 0 {
		t.Fatalf("the snapshot reports an input after exit: %+v", queued)
	}
	if err := a.Send(prompt("late")); !errors.Is(err, agent.ErrExited) || len(*updates) != 3 {
		t.Fatalf("an agent that has ended accepted an input: %v, %+v", err, *updates)
	}
}

// A turn Claude starts itself is published, including one a resumed
// conversation starts before Claude has answered initialize.
func TestTurnsClaudeStartsArePublished(t *testing.T) {
	for _, starting := range []bool{false, true} {
		var a *Agent
		var updates *recorder
		if starting {
			a, updates = startingAgent(io.Discard, make(chan agent.Event), nil)
		} else {
			a, _, updates = testAgent()
		}
		state(t, a, "running")
		output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"tick"}}}`)
		output(t, a, `{"type":"result","subtype":"success","result":"tick"}`)
		output(t, a, `{"type":"result","subtype":"success","result":""}`)
		state(t, a, "idle")
		// A result with nothing streamed is the turn's text.
		state(t, a, "running")
		output(t, a, `{"type":"result","subtype":"success","result":"tock"}`)
		state(t, a, "idle")
		if starting {
			a.Handle(initialized)
		}
		a.Handle(process.Exit{})
		types := []string{}
		for _, u := range *updates {
			if u.MessageID != "" {
				t.Fatalf("starting %v: self-started turn update has a message ID: %+v", starting, u)
			}
			types = append(types, u.Type)
		}
		if strings.Join(types, ",") != "state,text_delta,result,state,state,text_delta,result,state,exited" {
			t.Fatalf("starting %v: unexpected updates: %v", starting, types)
		}
		if u := ofType(*updates, "text_delta")[1]; u.Text != "tock" {
			t.Fatalf("starting %v: the second turn's text is %q, want tock", starting, u.Text)
		}
	}
}

func TestTopLevelToolCallsArePublished(t *testing.T) {
	a, input, updates, id := promptingAgent(t)
	output(t, a, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}`)
	output(t, a, `{"type":"assistant","parent_tool_use_id":"t0","message":{"content":[{"type":"tool_use","id":"t2","name":"Read","input":{}}]}}`)
	output(t, a, `{"type":"user","parent_tool_use_id":"t0","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":"sub"}]}}`)
	png := []byte("\x89PNG\r\n\x1a\nrest")
	encoded := base64.StdEncoding.EncodeToString(png)
	notImage := base64.StdEncoding.EncodeToString([]byte("<svg></svg>"))
	output(t, a, `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[`+
		`{"type":"text","text":"a"},{"type":"image"},`+
		`{"type":"image","source":{"type":"base64","media_type":"image/png","data":"`+encoded+`"}},`+
		`{"type":"image","source":{"type":"url","url":"https://example.com/a.png"}},`+
		`{"type":"image","source":{"type":"base64","media_type":"image/png","data":"`+notImage+`"}},`+
		`{"type":"text","text":"b"}]}]}}`)
	if !slices.Equal(kinds(*updates), []string{kind("tool_use", id, ""), kind("tool_result", id, "")}) {
		t.Fatalf("expected the top-level call and result only: %+v", *updates)
	}
	use, result := ofType(*updates, "tool_use")[0], ofType(*updates, "tool_result")[0]
	if use.ToolUseID != "t1" || use.ToolName != "Bash" || string(use.Input) != `{"command":"ls"}` {
		t.Fatalf("unexpected tool_use: %+v", use)
	}
	if result.ToolUseID != "t1" || result.Result.Text != "a\nb" || !result.Result.IsError {
		t.Fatalf("unexpected tool_result: %+v", result)
	}
	if len(result.Images) != 1 || result.Images[0].MimeType != "image/png" || !bytes.Equal(result.Images[0].Data, png) {
		t.Fatalf("the tool_result carried images %+v, not the one PNG", result.Images)
	}

	// A call an interrupt stopped has no tool_result, so it shows stopped.
	output(t, a, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t3","name":"Bash","input":{"command":"sleep 30"}}]}}`)
	stop := interrupt(a, updates)
	*updates = nil
	acknowledge(t, a, controlRequestID(t, input), "success")
	output(t, a, `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t3","is_error":true,"content":"The user doesn't want to proceed with this tool use. The tool use was rejected."}]}}`)
	output(t, a, `{"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}`)
	output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools"}`)
	state(t, a, "idle")
	if !stop.answered || stop.err != nil {
		t.Fatalf("the interrupt was not answered at idle: %+v", stop)
	}
	for _, u := range *updates {
		if u.Type == "tool_result" {
			t.Fatalf("the stopped call got a tool_result: %+v", *updates)
		}
	}
	if got := kinds(*updates); len(got) == 0 || got[0] != kind("result", id, "") || ofType(*updates, "result")[0].Result.Text != "Interrupted" || !ofType(*updates, "result")[0].Result.Interrupted {
		t.Fatalf("the stopped turn did not end with Interrupted: %+v", *updates)
	}

	// The next turn's error results are published again.
	next, err := sendTestPrompt(a, "again")
	if err != nil {
		t.Fatal(err)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+next+`","state":"started"}`)
	*updates = nil
	output(t, a, `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t4","is_error":true,"content":"failed"}]}}`)
	if !slices.Equal(kinds(*updates), []string{kind("tool_result", next, "")}) || ofType(*updates, "tool_result")[0].ToolUseID != "t4" || !ofType(*updates, "tool_result")[0].Result.IsError {
		t.Fatalf("an error result after the stopped turn was not published: %+v", *updates)
	}
}

func TestThinkingIsPublished(t *testing.T) {
	a, _, updates, id := promptingAgent(t)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":""}}}`)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Two plus two."}}}`)
	output(t, a, `{"type":"stream_event","parent_tool_use_id":"t0","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"sub"}}}`)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"signature_delta","signature":"abc"}}}`)
	output(t, a, `{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"Two plus two.","signature":"abc"}]}}`)
	if !slices.Equal(kinds(*updates), []string{kind("reasoning_delta", id, "")}) {
		t.Fatalf("expected the top-level thinking only: %+v", *updates)
	}
	if u := ofType(*updates, "reasoning_delta")[0]; u.Text != "Two plus two." {
		t.Fatalf("unexpected reasoning update: %+v", u)
	}
}

func TestUsageIsPublished(t *testing.T) {
	a, _, updates, id := promptingAgent(t)
	output(t, a, `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{`+
		`"seven_day":{"utilization":0.39,"resetsAt":1794193200,"status":"allowed"},`+
		`"five_hour":{"utilization":0.01,"resetsAt":1793767800,"status":"allowed"},`+
		`"seven_day_opus":{"utilization":0.5,"resetsAt":1794193200,"status":"allowed"}}}}`)
	output(t, a, `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1793767800}}`)
	if !slices.Equal(kinds(*updates), []string{kind("usage", id, "")}) {
		t.Fatalf("expected one usage update: %+v", *updates)
	}
	u := ofType(*updates, "usage")[0]
	want := []agent.UsageWindow{
		{IntervalSeconds: 18000, UsedPercent: 1, ResetsAt: time.Unix(1793767800, 0)},
		{IntervalSeconds: 604800, UsedPercent: 39, ResetsAt: time.Unix(1794193200, 0)},
	}
	if len(u.Usage) != len(want) {
		t.Fatalf("unexpected usage update: %+v", u)
	}
	for i, w := range want {
		got := u.Usage[i]
		if got.IntervalSeconds != w.IntervalSeconds || math.Abs(got.UsedPercent-w.UsedPercent) > 1e-9 || !got.ResetsAt.Equal(w.ResetsAt) {
			t.Fatalf("window %d is %+v, want %+v", i, got, w)
		}
	}
}

// A main-thread assistant message's context is published once a result has
// reported its model's window, and again each time it changes.
func TestContextIsPublished(t *testing.T) {
	a, _, updates, _ := promptingAgent(t)
	assistant := func(id, model, parent string, input, read, created int) string {
		return fmt.Sprintf(`{"type":"assistant","parent_tool_use_id":%q,"message":{"id":%q,"model":%q,"content":[],`+
			`"usage":{"input_tokens":%d,"cache_read_input_tokens":%d,"cache_creation_input_tokens":%d,"output_tokens":7}}}`,
			parent, id, model, input, read, created)
	}
	contexts := func() []agent.ContextUsage {
		var c []agent.ContextUsage
		for _, u := range ofType(*updates, "context") {
			c = append(c, *u.Context)
		}
		return c
	}
	output(t, a, assistant("m1", "claude-haiku-5-5", "", 10, 200, 30))
	output(t, a, assistant("m0", "<synthetic>", "", 0, 0, 0))
	if c := contexts(); len(c) != 0 {
		t.Fatalf("context published before any window: %+v", c)
	}
	output(t, a, `{"type":"result","subtype":"success","result":"done","terminal_reason":"completed",`+
		`"modelUsage":{"claude-haiku-5-5":{"contextWindow":1000000},"claude-sonnet-5-5":{"contextWindow":0}}}`)
	if c := contexts(); !slices.Equal(c, []agent.ContextUsage{{Tokens: 240, Window: 1000000}}) {
		t.Fatalf("the result did not publish the context: %+v", c)
	}
	output(t, a, assistant("m1", "claude-haiku-5-5", "", 10, 200, 30))
	output(t, a, assistant("s1", "claude-haiku-5-5", "toolu_1", 5, 0, 0))
	output(t, a, assistant("m2", "<synthetic>", "", 0, 0, 0))
	if c := contexts(); len(c) != 1 {
		t.Fatalf("a repeated, subagent, or synthetic line published: %+v", c)
	}
	output(t, a, assistant("m3", "claude-haiku-5-5", "", 20, 500, 0))
	if c := contexts(); !slices.Equal(c, []agent.ContextUsage{{Tokens: 240, Window: 1000000}, {Tokens: 520, Window: 1000000}}) {
		t.Fatalf("a later message did not publish at once: %+v", c)
	}
}

// Claude exits on its own only on failure, which clients see even when no
// prompt is active; stopping an idle agent publishes no exit notice.
func TestUnexpectedExitIsReported(t *testing.T) {
	exit := process.Exit{Err: errors.New("exit status 1")}
	const exitReason = "Claude exited: exit status 1"
	checkExit := func(t *testing.T, a *Agent, updates recorder, id, reason string) {
		t.Helper()
		exits := ofType(updates, "exited")
		if !a.Exited() || len(exits) != 1 || exits[0].MessageID != id || exits[0].Error != reason {
			t.Fatalf("expected one exit naming %q with reason %q: %+v", id, reason, updates)
		}
	}

	t.Run("stderr without a prompt", func(t *testing.T) {
		a, _, updates := testAgent()
		a.Handle(process.Exit{Err: exit.Err, Stderr: "an unexpected diagnostic"})
		checkExit(t, a, *updates, "", exitReason+"\nan unexpected diagnostic")
	})

	t.Run("before uptake", func(t *testing.T) {
		a, _, updates := testAgent()
		id, err := sendTestPrompt(a, "hello")
		if err != nil {
			t.Fatal(err)
		}
		*updates = nil
		a.Handle(plainText("API Error: Connection refused"))
		a.Handle(exit)
		checkExit(t, a, *updates, id, exitReason+"\nAPI Error: Connection refused")
		if len(*updates) != 2 || !cancelled((*updates)[:1], []string{id}) {
			t.Fatalf("the untaken input was not only cancelled: %+v", *updates)
		}
	})

	t.Run("after uptake with untaken follow-ups", func(t *testing.T) {
		a, input, updates, taken := promptingAgent(t)
		a.Handle(plainText("current turn diagnostic"))
		ids := sendHeld(t, a)
		if got := written(t, input); !slices.Equal(got, ids) {
			t.Fatalf("Claude should have been sent both follow-ups: %v", got)
		}
		before := len(*updates)
		a.Handle(exit)
		checkExit(t, a, *updates, taken, exitReason+"\ncurrent turn diagnostic")
		if len(ofType(*updates, "prompt")) != 0 || len(*updates) != before+len(ids)+1 ||
			!cancelled((*updates)[before:len(*updates)-1], ids) {
			t.Fatalf("the untaken follow-ups were not only cancelled in order: %+v", *updates)
		}
	})

	t.Run("initialize clears startup text", func(t *testing.T) {
		a, updates := startingAgent(io.Discard, make(chan agent.Event), nil)
		a.Handle(plainText("startup diagnostic"))
		a.Handle(initialized)
		a.Handle(exit)
		checkExit(t, a, *updates, "", exitReason)
	})

	t.Run("writing a new prompt clears old text", func(t *testing.T) {
		a, _, updates := testAgent()
		a.Handle(plainText("diagnostic while idle"))
		id, err := sendTestPrompt(a, "hello")
		if err != nil {
			t.Fatal(err)
		}
		a.Handle(exit)
		checkExit(t, a, *updates, id, exitReason)
	})

	t.Run("uptake clears old text", func(t *testing.T) {
		a, _, updates := testAgent()
		id, err := sendTestPrompt(a, "hello")
		if err != nil {
			t.Fatal(err)
		}
		a.Handle(plainText("diagnostic before uptake"))
		output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
		a.Handle(exit)
		checkExit(t, a, *updates, id, exitReason)
	})

	t.Run("state transitions clear old text", func(t *testing.T) {
		for _, next := range []string{"running", "idle"} {
			t.Run(next, func(t *testing.T) {
				a, _, updates := testAgent()
				if next == "idle" {
					state(t, a, "running")
				}
				a.Handle(plainText("diagnostic before transition"))
				state(t, a, next)
				a.Handle(exit)
				checkExit(t, a, *updates, "", exitReason)
			})
		}
	})

	t.Run("completed turn clears old text before idle", func(t *testing.T) {
		a, _, updates, _ := promptingAgent(t)
		a.Handle(plainText("diagnostic from the completed turn"))
		output(t, a, `{"type":"result","subtype":"success","terminal_reason":"completed"}`)
		a.Handle(exit)
		checkExit(t, a, *updates, "", exitReason)
	})

	t.Run("a later failure keeps its own text", func(t *testing.T) {
		a, _, updates, _ := promptingAgent(t)
		a.Handle(plainText("diagnostic from the completed turn"))
		output(t, a, `{"type":"result","subtype":"success","terminal_reason":"completed"}`)
		state(t, a, "idle")
		a.Handle(plainText("a new diagnostic"))
		a.Handle(exit)
		checkExit(t, a, *updates, "", exitReason+"\na new diagnostic")
	})

	a, _, updates := stoppableAgent(t)
	a.Stop()
	if !a.Exited() || len(*updates) != 0 {
		t.Fatalf("a requested stop was reported as a failure: %+v", *updates)
	}

	// Claude's exit answers an interrupt waiting for its turn to end.
	a, _, updates = testAgent()
	state(t, a, "running")
	stop := interrupt(a, updates)
	if stop.ended != 0 {
		t.Fatalf("the interrupt answered tool calls before Claude exited: %+v", stop)
	}
	a.Handle(exit)
	if stop.ended != 1 || !stop.answered || stop.err != nil || stop.after != len(*updates) {
		t.Fatalf("an exit did not end calls and answer the waiting interrupt after its update: %+v, %+v", stop, *updates)
	}

	a, updates = agentWriting(failingWriter{}, make(chan agent.Event), nil)
	state(t, a, "running")
	stop = interrupt(a, updates)
	if stop.ended != 0 || !stop.answered || stop.err == nil {
		t.Fatalf("a failed write did not report the error immediately and hold the tool calls: %+v", stop)
	}
	a.Handle(process.Exit{})
	if stop.ended != 1 {
		t.Fatalf("an exit did not end calls after a failed interrupt write: %+v", stop)
	}
}

func TestStopReportsClaudeActivity(t *testing.T) {
	for _, tc := range []struct{ name, line string }{
		{"native turn", `{"type":"system","subtype":"session_state_changed","state":"running"}`},
		{"background task", `{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1"}]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, _, updates := stoppableAgent(t)
			output(t, a, tc.line)
			*updates = nil
			a.Stop()
			if !a.Exited() || !slices.Equal(kinds(*updates), []string{kind("exited", "", "")}) || (*updates)[0].Error != "Claude was stopped" {
				t.Fatalf("stopping %s did not publish an exit notice: %+v", tc.name, *updates)
			}
		})
	}
}

// Stop ends the agent at once, even when Claude ignores SIGTERM: Ox kills it
// in the background.
func TestStopKillsClaudeIgnoringSIGTERM(t *testing.T) {
	cmd := exec.Command("sh", "-c", "trap '' TERM; echo ready; exec sleep 60")
	a, _, _ := agentRunning(t, cmd)
	if e := <-a.Events(); e != plainText("ready") {
		t.Fatalf("Claude's first line was %+v", e)
	}
	a.Handle(initialized)
	a.Stop()
	if !a.Exited() {
		t.Fatal("Stop did not end the agent")
	}
	if err := cmd.Process.Signal(syscall.Signal(0)); err != nil {
		t.Fatalf("Stop waited for Claude to exit: %v", err)
	}
	select {
	case <-a.Reaped():
	case <-time.After(5 * time.Second):
		t.Fatal("Reaped stayed open past the kill of a Claude that ignores SIGTERM")
	}
	if err := cmd.Process.Signal(syscall.Signal(0)); err == nil {
		t.Fatal("Reaped closed while Claude was running")
	}
}

// Inputs sent while Claude starts are held, and written one at a time once
// Claude has answered initialize with the session's flags.
func TestInputWaitsForStartup(t *testing.T) {
	input := new(bytes.Buffer)
	a, updates := startingAgent(input, make(chan agent.Event), nil)
	held := agent.Input{MessageID: newUUID(), Text: "steer", From: "other", FromLabel: "Other", Content: "wrapped steer"}
	if err := a.Send(held); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(kinds(*updates), []string{kind("prompt_queued", held.MessageID, ""), kind("state", held.MessageID, "running")}) ||
		ofType(*updates, "prompt_queued")[0].From != "other" || input.Len() != 0 {
		t.Fatalf("held input was not published as queued and running, or was written: %+v, %q", *updates, input)
	}
	second := prompt("again")
	if err := a.Send(second); err != nil {
		t.Fatalf("a second input was refused while Claude starts: %v", err)
	}
	if !slices.Equal(kinds(*updates), []string{kind("prompt_queued", held.MessageID, ""), kind("state", held.MessageID, "running"), kind("prompt_queued", second.MessageID, "")}) || input.Len() != 0 {
		t.Fatalf("the second held input was not published once, or was written: %+v, %q", *updates, input)
	}
	if snapshot := a.Snapshot(); snapshot.State != "running" || !reflect.DeepEqual(snapshot.Queued, []agent.Input{held, second}) {
		t.Fatalf("the snapshot does not report the held inputs: %+v", snapshot)
	}
	if a.Idle() {
		t.Fatal("a starting agent is idle")
	}
	if a.Parkable() {
		t.Fatal("a starting agent is parkable")
	}
	state(t, a, "idle")
	if a.Snapshot().State != "running" || input.Len() != 0 {
		t.Fatalf("Claude's idle during startup released the held input: %+v, %q", a.Snapshot(), input)
	}
	*updates = nil

	a.Handle(initialized)
	if ids := written(t, input); !slices.Equal(ids, []string{held.MessageID, second.MessageID}) {
		t.Fatal(ids)
	}
	if len(*updates) != 0 || !slices.Equal(queuedIDs(a), []string{held.MessageID, second.MessageID}) {
		t.Fatalf("writing the held input republished it or released it: %+v", *updates)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+held.MessageID+`","state":"started"}`)
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+second.MessageID+`","state":"started"}`)
	if !slices.Equal(kinds(*updates), []string{kind("prompt", held.MessageID, ""), kind("prompt", second.MessageID, "")}) || input.Len() != 0 || len(queuedIDs(a)) != 0 {
		t.Fatalf("startup uptake: %+v, %q", *updates, input)
	}

	// Interrupt drops the held inputs, oldest first, which leaves the agent
	// idle, and writes nothing.
	input = new(bytes.Buffer)
	a, updates = startingAgent(input, make(chan agent.Event), nil)
	ids := sendHeld(t, a)
	*updates = nil
	if stop := interrupt(a, updates); stop.ended != 1 || !stop.answered || stop.err != nil {
		t.Fatalf("an interrupt with nothing to stop did not end calls and complete at once: %+v", stop)
	}
	if !cancelledToIdle(*updates, ids) || input.Len() != 0 || a.Snapshot().State != "idle" || len(a.Snapshot().Queued) != 0 {
		t.Fatalf("an interrupt while Claude starts did not drop the held inputs alone: %+v, %q, %+v", *updates, input, a.Snapshot())
	}
	*updates = nil
	a.Handle(initialized)
	if len(*updates) != 0 || input.Len() != 0 || !a.Idle() {
		t.Fatalf("Claude's answer did not release the agent: %+v, %q", *updates, input)
	}
	if err := a.Send(prompt("next")); err != nil {
		t.Fatalf("the started agent refused a prompt: %v", err)
	}

	// A resumed process can run a turn of its own before Claude answers.
	// Interrupt drops the held inputs and stops that turn.
	input = new(bytes.Buffer)
	a, updates = startingAgent(input, make(chan agent.Event), nil)
	state(t, a, "running")
	ids = sendHeld(t, a)
	*updates = nil
	stop := interrupt(a, updates)
	if !cancelled(*updates, ids) || !strings.Contains(input.String(), `"subtype":"interrupt"`) || strings.Contains(input.String(), "cancel_queued") {
		t.Fatalf("an interrupt during a startup turn did not drop the held inputs and stop the turn: %+v, %q", *updates, input)
	}
	*updates = nil
	output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools"}`)
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("result", "", ""), kind("state", "", "idle")}) || ofType(*updates, "result")[0].Result.Text != "Interrupted" || !ofType(*updates, "result")[0].Result.Interrupted {
		t.Fatalf("the stopped startup turn did not end as interrupted and idle: %+v", *updates)
	}
	if !stop.answered || stop.after != 2 {
		t.Fatalf("the stopped startup turn's idle did not answer the interrupt: %+v", stop)
	}

	// A startup turn that fails publishes its error, and the start goes on.
	a, updates = startingAgent(io.Discard, make(chan agent.Event), nil)
	state(t, a, "running")
	*updates = nil
	output(t, a, `{"type":"result","subtype":"success","is_error":true,"result":"API Error: 529 overloaded","terminal_reason":"model_error"}`)
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("result", "", ""), kind("state", "", "idle")}) || !ofType(*updates, "result")[0].Result.IsError ||
		ofType(*updates, "result")[0].Result.Text != "API Error: 529 overloaded" {
		t.Fatalf("the failed startup turn did not publish its error: %+v", *updates)
	}
	a.Handle(initialized)
	if !a.Idle() || a.Exited() {
		t.Fatalf("a failed startup turn ended the start: %+v", a.Snapshot())
	}

	// Stop drops the held inputs and names the latest in its exit notice.
	a, _, updates = stoppableStartingAgent(t)
	ids = sendHeld(t, a)
	*updates = nil
	a.Stop()
	if !a.Exited() || !slices.Equal(kinds(*updates), []string{kind("prompt_cancelled", ids[0], ""), kind("prompt_cancelled", ids[1], ""), kind("exited", ids[1], "")}) ||
		(*updates)[2].Error != "Claude was stopped" {
		t.Fatalf("a stop while Claude starts did not drop the held inputs and report the stop: %+v", *updates)
	}

	// A failed start drops the held inputs and names the latest.
	a, updates = startingAgent(io.Discard, make(chan agent.Event), nil)
	ids = sendHeld(t, a)
	*updates = nil
	a.Handle(process.Exit{Err: errors.New("exit status 1")})
	if !slices.Equal(kinds(*updates), []string{kind("prompt_cancelled", ids[0], ""), kind("prompt_cancelled", ids[1], ""), kind("exited", ids[1], "")}) {
		t.Fatalf("a failed start did not drop the held inputs and name the latest: %+v", *updates)
	}
}

// sendHeld sends two prompts, hello and again, and returns their IDs.
func sendHeld(t *testing.T, a *Agent) []string {
	t.Helper()
	var ids []string
	for _, text := range []string{"hello", "again"} {
		id, err := sendTestPrompt(a, text)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return ids
}

// cancelled reports that updates are exactly prompt_cancelled for ids, in
// order.
func cancelled(updates []agent.Update, ids []string) bool {
	if len(updates) != len(ids) {
		return false
	}
	for i, u := range updates {
		if u.Type != "prompt_cancelled" || u.MessageID != ids[i] {
			return false
		}
	}
	return true
}

// cancelledToIdle reports that updates are exactly prompt_cancelled for ids,
// in order, then the idle state that dropping the last untaken input leaves.
func cancelledToIdle(updates []agent.Update, ids []string) bool {
	last := len(updates) - 1
	return last >= 0 && cancelled(updates[:last], ids) && updates[last].Type == "state" && updates[last].State == "idle"
}

// A background subagent's findings arrive in a turn Claude starts after the
// prompt's result. That turn is not the prompt's, though the prompt holds the
// session until Claude is idle.
func TestTurnAfterPromptResultIsClaudes(t *testing.T) {
	a, _, updates := testAgent()
	id, err := sendTestPrompt(a, "start a background agent")
	if err != nil {
		t.Fatal(err)
	}
	output(t, a, `{"type":"command_lifecycle","command_uuid":"`+id+`","state":"started"}`)
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"launched"}}}`)
	output(t, a, `{"type":"result","subtype":"success","result":"launched"}`)
	for _, u := range *updates {
		if u.MessageID != id {
			t.Fatalf("the prompt's turn was not attributed to it: %+v", u)
		}
	}
	*updates = nil
	output(t, a, `{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"found it"}}}`)
	output(t, a, `{"type":"result","subtype":"success","result":"found it"}`)
	output(t, a, `{"type":"result","subtype":"success","result":""}`)
	if a.Idle() {
		t.Fatal("the prompt released the session before Claude was idle")
	}
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("text_delta", "", ""), kind("result", "", ""), kind("state", id, "idle")}) {
		t.Fatalf("Claude's own turn was attributed to the prompt: %+v", *updates)
	}
}

// A turn that ends with no text publishes its result. The bookkeeping result
// that follows an automatic turn, which has no terminal_reason, is not
// published.
func TestEmptyTurnResultIsPublished(t *testing.T) {
	a, _, updates, id := promptingAgent(t)
	output(t, a, `{"type":"result","subtype":"success","result":"","terminal_reason":"completed"}`)
	output(t, a, `{"type":"result","subtype":"success","result":""}`)
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("result", id, ""), kind("state", id, "idle")}) {
		t.Fatalf("the empty turn did not publish one result: %+v", *updates)
	}
	if r := ofType(*updates, "result")[0].Result; r.Text != "" || r.IsError {
		t.Fatalf("the empty turn's result is %+v", r)
	}
}

// A turn that ends while a background task Claude started still runs leaves
// the session in background, which is idle for settings, until the task ends.
func TestBackgroundTasksAfterTurn(t *testing.T) {
	a, input, updates, id := promptingAgent(t)
	tasks := func(list string) {
		output(t, a, `{"type":"system","subtype":"background_tasks_changed","tasks":`+list+`}`)
	}
	tasks(`[{"task_id":"b0"}]`)
	tasks(`[]`)
	tasks(`[{"task_id":"b1"}]`)
	output(t, a, `{"type":"result","subtype":"success","result":""}`)
	if len(*updates) != 0 {
		t.Fatalf("background tasks during a turn changed the state: %+v", *updates)
	}

	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("state", id, agent.StateBackground)}) {
		t.Fatalf("a turn ending with a background task did not publish background for its prompt: %+v", *updates)
	}
	if got := a.Snapshot().State; got != agent.StateBackground {
		t.Fatalf("snapshot state %q, want background", got)
	}

	if !a.Idle() {
		t.Fatal("an agent in background is not idle")
	}
	result := make(chan error, 1)
	a.Configure(agent.ModelEffort{Model: "haiku"}, replyTo(result))
	acknowledge(t, a, controlRequestID(t, input), "success")
	if err := <-result; err != nil {
		t.Fatalf("configuration refused in background: %v", err)
	}

	*updates = nil
	state(t, a, "running")
	state(t, a, "idle")
	if !slices.Equal(kinds(*updates), []string{kind("state", "", agent.StateRunning), kind("state", "", agent.StateBackground)}) {
		t.Fatalf("a turn Claude started with a background task running did not end in background: %+v", *updates)
	}

	*updates = nil
	tasks(`[]`)
	if !slices.Equal(kinds(*updates), []string{kind("state", "", agent.StateIdle)}) {
		t.Fatalf("the last background task's end did not publish idle: %+v", *updates)
	}
}
