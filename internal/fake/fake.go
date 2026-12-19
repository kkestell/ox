package fake

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

type Agent struct {
	events       chan agent.Event
	done         chan struct{} // closed on exit, so late ticks deliver nothing
	onUpdate     func(agent.Update)
	onResumable  func(string)
	onConfigured func(agent.Settings)

	tracker  *agent.Tracker // inputs not taken, the reported state, and background tasks
	settings agent.Settings
	turn     string              // the ID of the input whose turn is running
	steps    []agent.Update      // the turn's updates still to publish, one per tick
	pace     time.Duration       // the delay between the turn's steps
	reply    string              // the turn's reply, sent once its steps are published; empty keeps it running
	usage    []agent.UsageWindow // reported after the turn's reply, when the input asked
	context  *agent.ContextUsage // reported after the turn's reply, when the input asked
	tool     string              // the ID of the tool call the prompt asked to approve
	approval *agent.Approval     // pending until answered, interrupted, or stopped
	config   *configured         // the configuration awaiting its tick
	exited   bool
}

// step is the delay between a turn's steps.
const step = 50 * time.Millisecond

// streamLines is the length of a "stream" reply.
const streamLines = 100

// maxPieces is the most steps a reply or its reasoning streams in, so a turn's
// length does not grow with its input.
const maxPieces = 4

// tick publishes the next step of a turn.
type tick struct{ turn string }

// taskEnded ends a background task.
type taskEnded struct{}

// configured completes a configuration a tick after it starts, as Claude
// acknowledges one after a delay.
type configured struct {
	change agent.ModelEffort
	done   func(error)
}

// Ask echoes text after its first line, the tag that opens the prompt a
// session is titled from, as the fake harness echoes prompts.
func Ask(ctx context.Context, model, effort, instructions, text string) (string, error) {
	_, rest, _ := strings.Cut(text, "\n")
	return rest, nil
}

func Start(options agent.Options) (agent.Agent, error) {
	a := &Agent{
		events: make(chan agent.Event), done: make(chan struct{}),
		onUpdate: options.OnUpdate, onConfigured: options.OnConfigured, settings: options.Settings,
	}
	a.tracker = agent.NewTracker(a.publish, options.OnIdle)
	if options.Resume == "" {
		a.onResumable = options.OnResumable
	}
	return a, nil
}

func (a *Agent) Events() <-chan agent.Event {
	return a.events
}

func (a *Agent) publish(update agent.Update) {
	update.Time = time.Now()
	if update.MessageID == "" {
		update.MessageID = a.turn
	}
	a.onUpdate(update)
}

// after delivers event through Events d from now.
func (a *Agent) after(d time.Duration, event agent.Event) {
	time.AfterFunc(d, func() {
		select {
		case a.events <- event:
		case <-a.done:
		}
	})
}

func (a *Agent) Handle(event agent.Event) {
	switch e := event.(type) {
	case *configured:
		a.config = nil
		if e.change.Model == refusedModel {
			e.done(fmt.Errorf("the fake harness refused model %s", refusedModel))
		} else {
			if settings := a.settings.With(e.change); settings != a.settings {
				a.settings = settings
				a.onConfigured(settings)
			}
			e.done(nil)
		}
		if a.tracker.Len() > 0 {
			a.begin()
		}
	case taskEnded:
		a.tracker.SetTasks(a.tracker.Tasks() - 1)
	case tick:
		if e.turn != a.turn {
			return // its turn was interrupted
		}
		if a.tracker.Len() > 0 {
			a.begin()
			return
		}
		if len(a.steps) > 0 {
			a.publish(a.steps[0])
			a.steps = a.steps[1:]
			a.after(a.pace, tick{a.turn})
			return
		}
		if a.reply != "" {
			a.finish(agent.Result{Text: a.reply})
		}
	}
}

func (a *Agent) finish(result agent.Result) {
	a.steps, a.reply = nil, ""
	a.publish(agent.Update{Type: agent.UpdateResult, Result: &result})
	if a.usage != nil {
		a.publish(agent.UsageUpdate(a.usage))
		a.usage = nil
	}
	if a.context != nil {
		a.publish(agent.ContextUpdate(a.context))
		a.context = nil
	}
	if a.onResumable != nil {
		a.onResumable(rand.Text())
		a.onResumable = nil
	}
	a.tracker.Report(agent.StateIdle, "")
	a.turn = ""
}

func (a *Agent) Snapshot() agent.Snapshot {
	snapshot := agent.Snapshot{State: a.tracker.State(), Approvals: []agent.Approval{}, Queued: a.tracker.Queued()}
	if a.approval != nil {
		snapshot.Approvals = append(snapshot.Approvals, *a.approval)
	}
	return snapshot
}

func (a *Agent) Idle() bool {
	return a.tracker.Idle() && a.config == nil
}

// Send queues the input, and starts a turn with it when the agent is idle.
// The reply echoes the input's Content, which the model would receive, and
// the count of its images, streamed in at most a few pieces. An input
// "background <milliseconds>" also starts a background task that runs that
// long, an input "wait <milliseconds>" keeps the turn running that long before
// the reply, an input "read image" calls Read on red.png, whose result is
// RedPNG, before the reply, an input "think <text>" streams text as reasoning
// before the reply, an input "usage <percent> <percent>" reports those
// percentages of the five-hour and weekly windows after the reply, an input
// "context <tokens> <window>" reports that context usage after the reply, and
// an input "stream <milliseconds>" streams a reply of streamLines lines, one
// line per step, that far apart, as Claude streams a long reply, and an input
// "play <milliseconds> <path>" publishes the updates in the JSON Lines file at
// path, one per step, that far apart, before the reply. An input "abort"
// ends the turn as interrupted without a Stop request.
func (a *Agent) Send(input agent.Input) error {
	idle := a.Idle()
	a.tracker.Accept(input)
	if idle {
		a.begin()
	}
	return nil
}

// Play takes a scene's opening input and publishes its scripted turn on the
// session goroutine. Without a result or approval the turn waits for Stop.
func (a *Agent) Play(turn []agent.Update, background bool, tool string, args json.RawMessage) {
	var at time.Time
	publish := a.onUpdate
	a.onUpdate = func(u agent.Update) { u.Time = at; publish(u) }
	defer func() { a.onUpdate = publish }()
	for _, u := range turn {
		at = u.Time
		switch u.Type {
		case agent.UpdatePrompt:
			a.tracker.Accept(agent.Input{MessageID: u.MessageID, Text: u.Text, Content: u.Text, From: u.From, FromLabel: u.FromLabel, Reports: u.Reports, Images: u.Images})
			a.turn = a.tracker.Take().MessageID
		case agent.UpdateResult:
			if background {
				a.tracker.SetTasks(1)
			}
			a.finish(*u.Result)
		default:
			a.publish(u)
		}
	}
	if tool != "" {
		a.reply = "Done."
		a.ask(tool, args)
	}
}

func (a *Agent) SetPermissionMode(mode agent.PermissionMode) error {
	if mode != a.settings.PermissionMode {
		a.settings.PermissionMode = mode
		a.onConfigured(a.settings)
	}
	return nil
}

func (a *Agent) SetDirectory(string) {}

// Only singleton inputs run fake commands; a batch produces one echo.
func (a *Agent) begin() {
	batch := a.tracker.NextBatch()
	var texts []string
	var images int
	for _, in := range batch {
		texts = append(texts, in.Content)
		images += len(in.Images)
	}
	a.turn = batch[len(batch)-1].MessageID
	var input agent.Input
	if len(batch) == 1 {
		input = batch[0]
	}
	for range batch {
		a.tracker.Take()
	}
	if input.Text == "abort" {
		a.finish(agent.Result{Text: "Interrupted", IsError: true, Interrupted: true})
		return
	}
	a.reply = "You said: " + strings.Join(texts, "\n\n")
	if images > 0 {
		a.reply += fmt.Sprintf(" [images: %d]", images)
	}
	a.steps = nil
	if thought, ok := strings.CutPrefix(input.Text, "think "); ok {
		a.steps = append(a.steps, deltas(agent.UpdateReasoningDelta, thought)...)
	}
	if input.Text == "read image" {
		id := rand.Text()
		a.steps = append(a.steps,
			agent.Update{Type: agent.UpdateToolUse, ToolUseID: id, ToolName: "Read", Input: json.RawMessage(`{"file_path":"red.png"}`)},
			agent.Update{Type: agent.UpdateToolResult, ToolUseID: id, Result: &agent.Result{}, Images: []agent.Image{redPNG}})
	}
	a.pace = step
	if pace, ok := durationRequest("stream", input.Text); ok {
		a.pace = pace
		var lines []string
		for i := range streamLines {
			lines = append(lines, fmt.Sprintf("line %d\n\n", i+1))
		}
		a.reply = strings.Join(lines, "")
		for _, line := range lines {
			a.steps = append(a.steps, agent.Update{Type: agent.UpdateTextDelta, Text: line})
		}
	} else if pace, path, ok := playRequest(input.Text); ok {
		a.pace = pace
		updates, err := script(path)
		if err != nil {
			a.finish(agent.Result{Text: err.Error(), IsError: true})
			return
		}
		a.steps = append(a.steps, updates...)
	} else {
		a.steps = append(a.steps, deltas(agent.UpdateTextDelta, a.reply)...)
	}
	a.usage = usageRequest(input.Text)
	a.context = contextRequest(input.Text)
	if d, ok := durationRequest("background", input.Text); ok {
		a.tracker.SetTasks(a.tracker.Tasks() + 1)
		a.after(d, taskEnded{})
	}
	if tool, toolInput, ok := approvalRequest(input.Text); ok {
		a.ask(tool, toolInput)
		return
	}
	delay := step
	if d, ok := durationRequest("wait", input.Text); ok {
		delay = d
	}
	a.after(delay, tick{a.turn})
}

// RedPNG is the 8×8 red PNG the "read image" tool call returns.
var RedPNG = func() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for x := range 8 {
		for y := range 8 {
			img.Set(x, y, color.RGBA{R: 255, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		panic(err)
	}
	return buf.Bytes()
}()

var redPNG, _ = agent.NewImage(RedPNG)

// split cuts text into at most maxPieces runs of whole words.
func split(text string) []string {
	words := strings.SplitAfter(text, " ")
	size := (len(words) + maxPieces - 1) / maxPieces
	var runs []string
	for len(words) > 0 {
		n := min(size, len(words))
		runs = append(runs, strings.Join(words[:n], ""))
		words = words[n:]
	}
	return runs
}

// deltas is text split into updates of kind.
func deltas(kind, text string) []agent.Update {
	var updates []agent.Update
	for _, piece := range split(text) {
		updates = append(updates, agent.Update{Type: kind, Text: piece})
	}
	return updates
}

// durationRequest reads a prompt of the form "<verb> <milliseconds>".
func durationRequest(verb, text string) (time.Duration, bool) {
	rest, ok := strings.CutPrefix(text, verb+" ")
	if !ok {
		return 0, false
	}
	ms, err := strconv.Atoi(rest)
	return time.Duration(ms) * time.Millisecond, err == nil
}

// playRequest reads a prompt of the form "play <milliseconds> <path>".
func playRequest(text string) (time.Duration, string, bool) {
	rest, ok := strings.CutPrefix(text, "play ")
	if !ok {
		return 0, "", false
	}
	ms, path, ok := strings.Cut(rest, " ")
	n, err := strconv.Atoi(ms)
	return time.Duration(n) * time.Millisecond, path, ok && err == nil
}

// script reads the updates in the JSON Lines file at path.
func script(path string) ([]agent.Update, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var updates []agent.Update
	decoder := json.NewDecoder(bytes.NewReader(data))
	for {
		var update agent.Update
		if err := decoder.Decode(&update); err == io.EOF {
			break
		} else if err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		updates = append(updates, update)
	}
	return updates, nil
}

// usageRequest reads a prompt of the form "usage <percent> <percent>" as the
// five-hour and weekly windows, each resetting at the start of 2027.
func usageRequest(text string) []agent.UsageWindow {
	var fiveHour, weekly float64
	if n, _ := fmt.Sscanf(text, "usage %g %g", &fiveHour, &weekly); n != 2 {
		return nil
	}
	resets := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	return []agent.UsageWindow{{IntervalSeconds: 5 * 60 * 60, UsedPercent: fiveHour, ResetsAt: resets}, {IntervalSeconds: 7 * 24 * 60 * 60, UsedPercent: weekly, ResetsAt: resets}}
}

// contextRequest reads a prompt of the form "context <tokens> <window>".
func contextRequest(text string) *agent.ContextUsage {
	var usage agent.ContextUsage
	if n, _ := fmt.Sscanf(text, "context %d %d", &usage.Tokens, &usage.Window); n != 2 {
		return nil
	}
	return &usage
}

// approvalRequest reads a prompt of the form "approve <tool> <input JSON>",
// which asks for approval of that tool call before the reply.
func approvalRequest(text string) (string, json.RawMessage, bool) {
	rest, ok := strings.CutPrefix(text, "approve ")
	if !ok {
		return "", nil, false
	}
	tool, input, ok := strings.Cut(rest, " ")
	if !ok || !json.Valid([]byte(input)) {
		return "", nil, false
	}
	return tool, json.RawMessage(input), true
}

// ask calls tool with input and waits for its approval, as Claude does in
// manual mode.
func (a *Agent) ask(tool string, input json.RawMessage) {
	a.tool = rand.Text()
	a.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: a.tool, ToolName: tool, Input: input})
	request, _ := json.Marshal(map[string]any{"subtype": "can_use_tool", "tool_name": tool, "input": input, "tool_use_id": a.tool})
	a.approval = &agent.Approval{RequestID: rand.Text(), ToolName: tool, Request: request}
	a.publish(agent.Update{Type: agent.UpdateApproval, RequestID: a.approval.RequestID, Request: request})
	a.tracker.Report(agent.StateRequiresAction, "")
}

// Approve answers the pending approval. The tool call's result is the
// response, so it shows what reached the harness.
func (a *Agent) Approve(requestID string, response agent.ApprovalResponse) error {
	if a.approval == nil || a.approval.RequestID != requestID {
		return agent.ErrApprovalNotFound
	}
	a.approval = nil
	encoded, _ := json.Marshal(response) // Allow and Deny always marshal
	a.publish(agent.Update{Type: agent.UpdateApprovalAnswered, RequestID: requestID})
	a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: a.tool, Result: &agent.Result{Text: string(encoded)}})
	a.tracker.Report(agent.StateRunning, "")
	a.after(step, tick{a.turn})
	return nil
}

// withdraw cancels the pending approval, if any, which ends its tool call.
func (a *Agent) withdraw() {
	if a.approval != nil {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: a.approval.RequestID})
		a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: a.tool, Result: &agent.Result{Text: "Cancelled", IsError: true}})
		a.approval = nil
	}
}

// Interrupt ends pending tool calls at once.
func (a *Agent) Interrupt(endCalls func(), done func(error)) {
	endCalls()
	a.withdraw()
	a.tracker.DropFrom(0)
	if !a.tracker.Idle() {
		a.finish(agent.Result{Text: "Interrupted", IsError: true, Interrupted: true})
	}
	done(nil)
}

// refusedModel is the model the fake harness refuses to switch to.
const refusedModel = "refused"

// Configure applies the change a tick later, or fails then for the model
// "refused".
func (a *Agent) Configure(change agent.ModelEffort, done func(error)) {
	a.config = &configured{change, done}
	a.after(step, a.config)
}

func (a *Agent) Parkable() bool {
	return a.Idle() && a.tracker.Tasks() == 0
}

func (a *Agent) Stop() {
	a.withdraw()
	final := a.tracker.End("stopped", a.turn)
	a.steps, a.reply = nil, ""
	if a.turn != "" {
		a.publish(final)
		a.turn = ""
	}
	if a.config != nil {
		a.config.done(agent.ErrExited)
		a.config = nil
	}
	a.exited = true
	close(a.done)
}

func (a *Agent) Exited() bool {
	return a.exited
}

// reaped is closed: the fake agent starts no process.
var reaped = func() chan struct{} {
	c := make(chan struct{})
	close(c)
	return c
}()

func (a *Agent) Reaped() <-chan struct{} {
	return reaped
}
