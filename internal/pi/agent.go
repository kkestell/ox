package pi

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
	"github.com/kkestell/ox/internal/skills"
)

// phase is what Ox is doing with the process. Each phase's fields exist only
// while the agent is in it.
//
//sumtype:decl
type phase interface{ isPhase() }

// starting holds the agent from spawn until Pi answers get_state. timedOut is
// set once Pi has had agent.StartupLimit and Ox has asked it to exit; its exit
// ends the start.
type starting struct{ timedOut bool }

type ready struct{}

// configuring holds the agent while a model or effort change runs, one
// command at a time.
type configuring struct {
	want agent.Settings
	done func(error)
}

// interrupting holds the agent from an interrupt until Pi answers abort.
type interrupting struct {
	endCalls []func() // nil once the stopped turn's server calls have ended
	stops    []func(error)
}

func (p *interrupting) endHeldCalls() {
	for _, end := range p.endCalls {
		end()
	}
	p.endCalls = nil
}

// commanding owns a context operation and any interrupt waiting for it.
type commanding struct {
	kind     agent.Builtin
	stops    []func(error)
	aborting bool
	result   *agent.Result
}

type exited struct{}

func (*starting) isPhase()     {}
func (ready) isPhase()         {}
func (*configuring) isPhase()  {}
func (*interrupting) isPhase() {}
func (*commanding) isPhase()   {}
func (exited) isPhase()        {}

// startupTimeout fires when Pi has had agent.StartupLimit to answer get_state.
type startupTimeout struct{}

// Agent drives one pi --mode rpc process. The session goroutine makes every
// call and owns every field.
type Agent struct {
	stdin     *json.Encoder
	events    chan agent.Event
	done      chan struct{} // closed when the agent ends, so late timers and output deliver nothing
	terminate func()        // asks the process to exit, and kills it if it does not
	reaped    <-chan struct{}

	phase phase
	// tracker holds every input Pi has not taken, oldest first. The first sent
	// of them are written to Pi.
	tracker    *agent.Tracker
	sent       int
	prompt     string // the ID of the prompt command Pi has not answered, or empty
	compacting bool   // Pi refuses a prompt while it compacts
	running    bool   // Pi is in a run, from agent_start to agent_settled
	turn       string // the ID of the input whose run is running
	last       message
	boldLabels map[int]*strings.Builder // possible GPT bold labels by content index, cleared at block or message end
	lastLabel  bool                     // the preceding reasoning block in this message ended in a label
	approvals  *agent.Approvals         // each request ID is its dialog's ID
	calls      map[string]func(record)
	nextID     int
	settings   agent.Settings
	resumed    string // the session file Pi was started on, or empty for a new conversation
	// unreported is the session file of a new or forked conversation, until
	// it is passed to OnResumable at the conversation's next message.
	unreported string
	// published is the context update this process last published, nil
	// until its first. The first is published even when unknown, so it
	// clears a figure an earlier process left in the history.
	published *agent.Update
	usage     []agent.UsageWindow // the subscription usage this process last published

	launch       string          // where the process runs, which relative paths start from
	directory    string          // where the session works, for Auto's file checks
	approved     map[string]bool // Ox tools that pass through to oxd
	onUpdate     func(agent.Update)
	onResumable  func(string)
	onConfigured func(agent.Settings)
	onError      func(error)
}

// newAgent returns an agent starting, which writes to stdin and whose
// process's output arrives on events until done is closed.
func newAgent(stdin io.Writer, events chan agent.Event, done chan struct{}, terminate func(), reaped <-chan struct{}, options agent.Options) *Agent {
	a := &Agent{
		stdin: json.NewEncoder(stdin), events: events, done: done, terminate: terminate, reaped: reaped,
		phase: &starting{}, calls: map[string]func(record){}, settings: options.Settings, resumed: options.Resume,
		launch: options.Workspace, directory: options.Directory, approved: map[string]bool{},
		onUpdate: options.OnUpdate, onResumable: options.OnResumable, onConfigured: options.OnConfigured, onError: options.OnError,
	}
	for _, tool := range options.MCP.Tools {
		a.approved[options.MCP.ToolPrefix()+tool] = true
	}
	a.tracker = agent.NewTracker(a.publish, options.OnIdle)
	a.approvals = agent.NewApprovals(a.tracker)
	return a
}

// begin asks Pi for its state, which ends the start, and bounds the wait.
func (a *Agent) begin() {
	// A failed write means Pi has exited or is exiting; its exit ends the
	// start.
	a.call(map[string]any{"type": "get_state"}, a.started)
	time.AfterFunc(agent.StartupLimit, func() {
		select {
		case a.events <- startupTimeout{}:
		case <-a.done:
		}
	})
}

// systemPrompt is the instructions appended to Pi's system prompt: Ox's
// style, then what Pi needs to know about running as Ox session oxSessionID
// in workspace with the MCP server mcp.
func systemPrompt(oxSessionID, workspace string, mcp agent.MCPServer, catalog []skills.Entry) string {
	return agent.OxPrompt(oxSessionID, workspace, mcp) + skills.Prompt(catalog)
}

func (a *Agent) Events() <-chan agent.Event {
	return a.events
}

// call writes command under a new ID and routes its response to reply.
func (a *Agent) call(command map[string]any, reply func(record)) (string, error) {
	a.nextID++
	id := strconv.Itoa(a.nextID)
	command["id"] = id
	if err := a.stdin.Encode(command); err != nil {
		a.onError(fmt.Errorf("write %s to Pi: %w", command["type"], err))
		return "", err
	}
	a.calls[id] = reply
	return id, nil
}

func (a *Agent) publish(update agent.Update) {
	update.Time = time.Now()
	if update.MessageID == "" {
		update.MessageID = a.turn
	}
	a.onUpdate(update)
}

func (a *Agent) Handle(event agent.Event) {
	switch e := event.(type) {
	case record:
		a.record(e)
	case plainText:
		a.onError(fmt.Errorf("pi wrote a line that is not JSON: %s", e))
	case startupTimeout:
		if s, ok := a.phase.(*starting); ok && !s.timedOut {
			s.timedOut = true
			a.terminate()
		}
	case process.Exit:
		a.exit(e)
	}
}

func (a *Agent) record(r record) {
	switch r.Type {
	case "response":
		reply, ok := a.calls[r.ID]
		if !ok {
			if !r.Success {
				a.onError(refusal{r.Command, r.Error})
			}
			return
		}
		delete(a.calls, r.ID)
		reply(r)
	case "agent_start":
		a.running = true
		if a.approvals.Len() == 0 {
			a.tracker.Report(agent.StateRunning, "")
		}
	case "agent_settled":
		a.settled(r.Aborted)
	case "message_start":
		if r.message().Role == "user" && a.sent > 0 {
			a.take()
		}
	case "message_end":
		a.flushPendingReasoning()
		a.messageEnd(r.message())
	case "message_update":
		if e := r.AssistantMessageEvent; e != nil {
			switch e.Type {
			case "text_delta":
				if e.Delta != "" {
					a.lastLabel = false
					a.publish(agent.Update{Type: agent.UpdateTextDelta, Text: e.Delta})
				}
			case "thinking_start":
				provider, model, _ := parseModel(a.settings.Model)
				if (provider == "openai" || provider == "openai-codex") && strings.HasPrefix(model, "gpt-") {
					if a.boldLabels == nil {
						a.boldLabels = make(map[int]*strings.Builder)
					}
					a.boldLabels[e.ContentIndex] = new(strings.Builder)
				}
			case "thinking_delta":
				a.thinkingDelta(e.ContentIndex, e.Delta)
			case "thinking_end":
				a.thinkingEnd(e.ContentIndex, e.Content)
			}
		}
	case "tool_execution_start":
		if r.ParentToolCallID == "" {
			a.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: r.ToolCallID, ToolName: r.ToolName, Input: r.Args})
		}
	case "tool_execution_end":
		// An interrupt ends each running call with an error result. A call
		// an interrupt stopped has no result, and the client shows it stopped.
		if r.ParentToolCallID == "" && (!r.IsError || !a.stopping()) {
			text, images := r.toolResult()
			a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: r.ToolCallID, Result: &agent.Result{Text: text, IsError: r.IsError}, Images: images})
		}
	case "compaction_start":
		a.compacting = true
	case "compaction_end":
		a.compacting = false
		if _, command := a.phase.(*commanding); !command {
			a.stats()
			a.writeNext()
		}
	case "extension_ui_request":
		a.dialog(r)
	case "extension_error":
		a.onError(fmt.Errorf("pi extension %s failed in %s: %s", r.ExtensionPath, r.Event, r.Error))
	}
}

const boldMarker = "**"
const labelSeparator = " "

// GPT can send several labels in one block. Leave the Markdown intact if
// any nonblank line is prose rather than a standalone bold label.
func reasoningLabels(text string) string {
	var labels []string
	for raw := range strings.Lines(text) {
		line := strings.TrimRight(raw, " \t\r\n")
		if line == "" {
			continue
		}
		body, open := strings.CutPrefix(line, boldMarker)
		label, closed := strings.CutSuffix(body, boldMarker)
		escaped := (len(label)-len(strings.TrimRight(label, `\`)))%2 != 0
		if !open || !closed || escaped || label == "" || strings.TrimSpace(label) != label || strings.ContainsAny(label, "*\r") {
			return ""
		}
		labels = append(labels, label)
	}
	return strings.Join(labels, labelSeparator)
}

func (a *Agent) thinkingDelta(index int, text string) {
	if pending := a.boldLabels[index]; pending != nil {
		pending.WriteString(text)
		text = pending.String()
		line := strings.TrimRight(text, " \t\r\n")
		line = line[strings.LastIndexByte(line, '\n')+1:]
		if strings.HasPrefix(boldMarker, line) || strings.HasPrefix(line, boldMarker) {
			return
		}
		delete(a.boldLabels, index)
	}
	a.publishReasoning(text, false)
}

func (a *Agent) thinkingEnd(index int, text string) {
	if pending := a.boldLabels[index]; pending != nil {
		delete(a.boldLabels, index)
		// Pi's final block can omit the separators it streamed between blocks.
		if suffix, ok := strings.CutPrefix(pending.String(), text); ok && strings.TrimSpace(suffix) == "" {
			text += suffix
		}
		if labels := reasoningLabels(text); labels != "" {
			a.publishReasoning(labels, true)
		} else if pending.Len() != 0 {
			a.publishReasoning(text, false)
		}
	}
}

func (a *Agent) flushPendingReasoning() {
	for _, index := range slices.Sorted(maps.Keys(a.boldLabels)) {
		a.publishReasoning(a.boldLabels[index].String(), false)
	}
	clear(a.boldLabels)
	a.lastLabel = false
}

func (a *Agent) publishReasoning(text string, label bool) {
	if text == "" {
		return
	}
	// Keep consecutive labels on one line, but start prose on a new paragraph.
	if a.lastLabel {
		if label {
			text = labelSeparator + text
		} else {
			text = "\n\n" + text
		}
	}
	a.lastLabel = label
	a.publish(agent.Update{Type: agent.UpdateReasoningDelta, Text: text})
}

// started ends the start with Pi's state: the model and thinking level must
// be the ones asked for, and a resumed conversation must hold messages.
func (a *Agent) started(r record) {
	if s, ok := a.phase.(*starting); !ok || s.timedOut {
		return
	}
	if !r.Success {
		a.giveUp(refusal{"get_state", r.Error}.Error())
		return
	}
	var st state
	json.Unmarshal(r.Data, &st)
	if err := check(st, a.settings); err != nil {
		a.giveUp(err.Error())
		return
	}
	if a.resumed != "" && st.MessageCount == 0 {
		a.onError(fmt.Errorf("resume conversation: %s holds no messages", a.resumed))
		a.onResumable("")
		a.giveUp(agent.LostConversation("pi"))
		return
	}
	// A fork's conversation continues under its own file.
	if st.SessionFile != a.resumed {
		a.unreported = st.SessionFile
	}
	a.phase = ready{}
	a.writeNext()
}

// check reports how Pi's state differs from the settings asked for.
func check(st state, want agent.Settings) error {
	if st.model() != want.Model {
		return fmt.Errorf("pi selected model %s instead of %s", cmp.Or(st.model(), "none"), want.Model)
	}
	if st.ThinkingLevel != level(want.Effort) {
		return fmt.Errorf("pi selected thinking level %s instead of %s", st.ThinkingLevel, level(want.Effort))
	}
	return nil
}

// giveUp asks Pi to exit and ends the agent with reason.
func (a *Agent) giveUp(reason string) {
	a.terminate()
	a.end(reason)
}

// broke stops Pi, which has broken Ox's expectations of its protocol.
func (a *Agent) broke(detail string) {
	a.giveUp("pi broke its protocol: " + detail)
}

func (a *Agent) Snapshot() agent.Snapshot {
	return agent.Snapshot{State: a.tracker.State(), Approvals: a.approvals.Pending(), Queued: a.tracker.Queued()}
}

// During a run, waiting inputs stay local until the extension holds the
// next model-step boundary. Standalone Pi's steering mode is untouched.
func (a *Agent) Send(input agent.Input) error {
	if _, ok := a.phase.(exited); ok {
		return agent.ErrExited
	}
	if input.Builtin == "" && a.canWrite() && !a.running && a.tracker.Len() == 0 {
		if err := a.write([]agent.Input{input}, ""); err != nil {
			return fmt.Errorf("send prompt to Pi: %w", err)
		}
	}
	a.tracker.Accept(input)
	if input.Builtin != "" {
		a.writeNext()
	}
	return nil
}

func (a *Agent) canWrite() bool {
	_, ok := a.phase.(ready)
	return ok && a.prompt == "" && a.sent == 0 && !a.compacting
}

func (a *Agent) writeNext() { a.dispatch("") }

// A nonempty boundary holds Pi's turn_end hook until preflight returns.
func (a *Agent) dispatch(boundary string) {
	if a.canWrite() && (!a.running || boundary != "") {
		batch := a.tracker.NextBatch()
		if len(batch) != 0 {
			if batch[0].Builtin == "" {
				if err := a.write(batch, boundary); err != nil {
					a.giveUp("write prompt to Pi: " + err.Error())
				}
				return
			}
			if !a.running && boundary == "" {
				a.runBuiltin(batch[0])
			}
		}
	}
	a.releaseBoundary(boundary)
}

func (a *Agent) runBuiltin(input agent.Input) {
	p := &commanding{kind: input.Builtin}
	a.phase = p
	a.turn = input.MessageID
	a.tracker.Take()
	switch input.Builtin {
	case agent.Clear:
		a.call(map[string]any{"type": "new_session"}, func(r record) {
			if !r.Success {
				a.finishBuiltin(p, r.Error, true)
				return
			}
			var data struct {
				Cancelled *bool `json:"cancelled"`
			}
			if err := json.Unmarshal(r.Data, &data); err != nil || data.Cancelled == nil {
				a.broke("new_session did not report whether it was cancelled")
				return
			}
			if *data.Cancelled {
				a.finishBuiltin(p, "pi cancelled the new session", true)
				return
			}
			a.onResumable("")
			a.resumed, a.unreported = "", ""
			a.call(map[string]any{"type": "get_state"}, func(r record) { a.cleared(p, r, false) })
		})
	case agent.Compact:
		command := map[string]any{"type": "compact"}
		if input.Content != "" {
			command["customInstructions"] = input.Content
		}
		a.call(command, func(r record) {
			text := "Conversation compacted"
			if !r.Success {
				text = r.Error
			}
			a.refreshBuiltin(p, text, !r.Success)
		})
	}
}

// cleared verifies the fresh session and restores settings that Pi reset to
// the process's original launch settings during replacement.
func (a *Agent) cleared(p *commanding, r record, restored bool) {
	if !r.Success {
		a.giveUp("pi refused get_state after /clear: " + r.Error)
		return
	}
	var st state
	json.Unmarshal(r.Data, &st)
	if st.SessionFile == "" || st.MessageCount != 0 {
		a.broke("/clear did not start an empty conversation")
		return
	}
	if err := check(st, a.settings); err != nil {
		if restored {
			a.giveUp(err.Error())
			return
		}
		a.selectSettings(st.model(), a.settings, func(r record, err error) {
			if err != nil {
				a.giveUp(err.Error())
				return
			}
			a.cleared(p, r, true)
		})
		return
	}
	a.unreported = st.SessionFile
	a.refreshBuiltin(p, "Conversation cleared", false)
}

func (a *Agent) refreshBuiltin(p *commanding, text string, isError bool) {
	a.call(map[string]any{"type": "get_session_stats"}, func(r record) {
		a.statsAnswered(r)
		a.finishBuiltin(p, text, isError)
	})
}

func (a *Agent) finishBuiltin(p *commanding, text string, isError bool) {
	p.result = &agent.Result{Text: text, IsError: isError}
	if isError && len(p.stops) > 0 {
		p.result = &agent.Result{Text: "Interrupted", IsError: true, Interrupted: true}
	}
	a.completeBuiltin(p)
}

func (a *Agent) completeBuiltin(p *commanding) {
	if p.result == nil || p.aborting {
		return
	}
	a.publish(agent.Update{Type: agent.UpdateResult, Result: p.result})
	a.phase = ready{}
	a.tracker.Report(agent.StateIdle, "")
	a.turn = ""
	for _, stop := range p.stops {
		stop(nil)
	}
	a.writeNext()
}

type image struct {
	Type     string `json:"type"`
	Data     []byte `json:"data"`
	MimeType string `json:"mimeType"`
}

func (a *Agent) write(batch []agent.Input, boundary string) error {
	var texts []string
	images := []image{}
	for _, in := range batch {
		texts = append(texts, in.Content)
		for _, i := range in.Images {
			images = append(images, image{Type: "image", Data: i.Data, MimeType: i.MimeType})
		}
	}
	id, err := a.call(map[string]any{"type": "prompt", "message": strings.Join(texts, "\n\n"), "images": images, "streamingBehavior": "steer"}, func(r record) { a.promptAnswered(r, boundary) })
	if err != nil {
		return err
	}
	a.prompt = id
	a.sent = len(batch)
	return nil
}

// One native user message confirms every original in the written frame.
func (a *Agent) take() {
	for ; a.sent > 0; a.sent-- {
		a.turn = a.tracker.Take().MessageID
	}
}

// The outstanding command is the last written input. A handled or refused
// command adds no user message and does not end a running turn.
func (a *Agent) promptAnswered(r record, boundary string) {
	a.prompt = ""
	var data struct {
		Disposition string `json:"disposition"`
	}
	json.Unmarshal(r.Data, &data)
	if !r.Success || data.Disposition == "handled" {
		reason := "pi handled this input without adding it to the conversation"
		if !r.Success {
			reason = "pi refused the input: " + r.Error
		}
		for ; a.sent > 0; a.sent-- {
			a.tracker.Refuse(0, reason)
		}
	}
	if p, ok := a.phase.(*interrupting); ok {
		a.abort(p, boundary)
		return
	}
	if a.releaseBoundary(boundary) {
		a.writeNext()
	}
}

// messageEnd records a completed message. Pi saves a new conversation at its
// first message, which makes it resumable.
func (a *Agent) messageEnd(m message) {
	if m.Role == "system" {
		return
	}
	if a.unreported != "" {
		a.onResumable(a.unreported)
		a.unreported = ""
	}
	if m.Role == "assistant" {
		a.last = m
		a.stats()
	}
}

// stats asks Pi for its session stats, whose context usage the answer
// publishes.
func (a *Agent) stats() {
	a.call(map[string]any{"type": "get_session_stats"}, a.statsAnswered)
}

// statsAnswered publishes the context usage Pi reports when it differs from
// the last one this process published, or is the process's first.
func (a *Agent) statsAnswered(r record) {
	if !r.Success {
		a.onError(refusal{"get_session_stats", r.Error})
		return
	}
	var st stats
	json.Unmarshal(r.Data, &st)
	update := agent.ContextUpdate(st.context())
	if a.published != nil && sameUsage(a.published.Context, update.Context) {
		return
	}
	a.published = &update
	a.publish(update)
}

// sameUsage reports whether a and b are the same figure, or both unknown.
func sameUsage(a, b *agent.ContextUsage) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// settled ends Pi's run with the result of its last assistant message.
func (a *Agent) settled(aborted bool) {
	result := agent.Result{Text: textOf(a.last.Content)}
	switch {
	case aborted || a.last.StopReason == "aborted":
		result = agent.Result{Text: "Interrupted", IsError: true, Interrupted: true}
	case a.last.StopReason == "error":
		result = agent.Result{Text: cmp.Or(a.last.ErrorMessage, "pi's request failed"), IsError: true}
	}
	a.publish(agent.Update{Type: agent.UpdateResult, Result: &result})
	a.last = message{}
	a.running = false
	a.approvals.Withdraw()
	a.tracker.Report(agent.StateIdle, "")
	a.turn = ""
	a.writeNext()
}

// Interrupt drops every input not yet written to Pi. When Pi still runs or
// holds inputs, it waits for the outstanding prompt, clears Pi's queue,
// cancels open dialogs and asks Pi to abort. Server tool calls end once Pi
// answers clear_queue or exits, or at once if no run needs stopping. done
// waits for the abort reply after the run settles, or for the process to end.
func (a *Agent) Interrupt(endCalls func(), done func(error)) {
	switch p := a.phase.(type) {
	case exited:
		endCalls()
		done(nil)
		return
	case *interrupting:
		if p.endCalls == nil {
			endCalls()
		} else {
			p.endCalls = append(p.endCalls, endCalls)
		}
		a.tracker.DropFrom(a.sent)
		p.stops = append(p.stops, done)
		return
	case *commanding:
		endCalls()
		a.tracker.DropFrom(0)
		p.stops = append(p.stops, done)
		for _, id := range a.approvals.Withdraw() {
			a.cancelDialog(id)
		}
		if p.kind == agent.Compact && p.result == nil && len(p.stops) == 1 {
			p.aborting = true
			a.stopControl("abort", func() {
				p.aborting = false
				a.completeBuiltin(p)
			})
		}
		return
	case *starting, ready, *configuring:
		// Only ready can have inputs written, and a run.
	}
	a.tracker.DropFrom(a.sent)
	if a.tracker.Idle() {
		endCalls()
		done(nil)
		return
	}
	p := &interrupting{endCalls: []func(){endCalls}, stops: []func(error){done}}
	a.phase = p
	if a.prompt == "" {
		a.abort(p, "")
	}
}

func (a *Agent) stopping() bool {
	switch p := a.phase.(type) {
	case *interrupting:
		return true
	case *commanding:
		return len(p.stops) > 0
	default:
		return false
	}
}

// Ending a dialog or a server tool call can free the run to take a queued
// steer. Wait for Pi to clear its queue before ending either; abort waits
// for the run to settle.
func (a *Agent) abort(p *interrupting, boundary string) {
	a.stopControl("clear_queue", func() {
		if !a.releaseBoundary(boundary) {
			return
		}
		for _, id := range a.approvals.Withdraw() {
			a.cancelDialog(id)
		}
		p.endHeldCalls()
		a.stopControl("abort", a.aborted)
	})
}

func (a *Agent) stopControl(command string, success func()) {
	_, err := a.call(map[string]any{"type": command}, func(r record) {
		if !r.Success {
			a.giveUp(refusal{command, r.Error}.Error())
			return
		}
		success()
	})
	if err != nil {
		a.giveUp(fmt.Sprintf("write %s to Pi: %v", command, err))
	}
}

// aborted ends an interrupt: the inputs Pi held are dropped, and inputs sent
// meanwhile are written.
func (a *Agent) aborted() {
	p, ok := a.phase.(*interrupting)
	if !ok {
		return
	}
	for ; a.sent > 0; a.sent-- {
		a.tracker.DropFirst()
	}
	a.phase = ready{}
	for _, stop := range p.stops {
		stop(nil)
	}
	a.writeNext()
}

// Idle is true while Pi is ready with no run, input, approval, or judgment.
func (a *Agent) Idle() bool {
	_, ok := a.phase.(ready)
	return ok && a.tracker.Idle() && a.approvals.Empty()
}

// SetPermissionMode takes effect at once: Ox routes each tool call by the
// mode it holds then.
func (a *Agent) SetPermissionMode(mode agent.PermissionMode) error {
	if mode != a.settings.PermissionMode {
		a.settings.PermissionMode = mode
		a.onConfigured(a.settings)
	}
	return nil
}

// SetDirectory takes effect at once: Ox routes each tool call by the
// directory it holds then.
func (a *Agent) SetDirectory(dir string) { a.directory = dir }

// Configure writes a model or effort change to Pi, one command at a time, and
// reads it back from Pi's state.
func (a *Agent) Configure(change agent.ModelEffort, done func(error)) {
	want := a.settings.With(change)
	if want == a.settings {
		done(nil)
		return
	}
	p := &configuring{want: want, done: done}
	a.phase = p
	a.selectSettings(a.settings.Model, want, func(r record, err error) { a.configured(p, r, err) })
}

// selectSettings selects the model, then its thinking level, then reads
// back Pi's actual settings, even if a change was refused.
func (a *Agent) selectSettings(current string, want agent.Settings, done func(record, error)) {
	provider, model, err := parseModel(want.Model)
	if err != nil {
		done(record{}, err)
		return
	}
	readBack := func(err error) {
		a.call(map[string]any{"type": "get_state"}, func(r record) { done(r, err) })
	}
	step := func(next func()) func(record) {
		return func(r record) {
			if !r.Success {
				readBack(refusal{r.Command, r.Error})
				return
			}
			next()
		}
	}
	// set_model picks its own thinking level, so the level follows it.
	thinking := func() {
		a.call(map[string]any{"type": "set_thinking_level", "level": level(want.Effort)}, step(func() { readBack(nil) }))
	}
	if want.Model != current {
		a.call(map[string]any{"type": "set_model", "provider": provider, "modelId": model}, step(thinking))
	} else {
		thinking()
	}
}

// configured ends a configuration with the settings Pi reports.
func (a *Agent) configured(p *configuring, r record, err error) {
	if r.Success {
		var st state
		json.Unmarshal(r.Data, &st)
		if err == nil {
			err = check(st, p.want)
		}
		actual := agent.Settings{Model: st.model(), Effort: effort(st.ThinkingLevel, p.want.Effort), PermissionMode: a.settings.PermissionMode}
		if actual != a.settings {
			modelChanged := actual.Model != a.settings.Model
			a.settings = actual
			a.onConfigured(actual)
			if modelChanged {
				a.stats()
			}
		}
	} else if err == nil {
		err = refusal{"get_state", r.Error}
	}
	a.phase = ready{}
	p.done(err)
	a.writeNext()
}

// Parkable is true while idle: Pi's session file holds the whole
// conversation, and no tool outlives its run.
func (a *Agent) Parkable() bool {
	return a.Idle()
}

// Stop asks Pi to exit, which kills its tool processes, and ends the agent at
// once. Pi exits, or is killed, in the background.
func (a *Agent) Stop() {
	a.terminate()
	a.end(a.tracker.StopReason("pi"))
}

func (a *Agent) exit(e process.Exit) {
	reason := "pi exited"
	if e.Err != nil {
		reason += ": " + e.Err.Error()
	}
	if s, ok := a.phase.(*starting); ok {
		switch {
		case s.timedOut:
			reason = "pi did not answer within one minute"
		case e.Stderr != "":
			// A failed start shows why, in Pi's words.
			a.end(e.Stderr)
			return
		}
	}
	if e.Stderr != "" {
		reason += "\n" + e.Stderr
	}
	a.end(reason)
}

// end ends the agent, for Stop, Pi's exit, a failed start, a lost
// conversation, or a broken protocol. It drops every input Pi has not taken,
// withdraws approvals, and answers a configuration or interrupts waiting. A
// nonempty reason is published as exited, naming the running turn's input, or
// else the latest untaken input.
func (a *Agent) end(reason string) {
	a.flushPendingReasoning()
	final := a.tracker.End(reason, a.turn)
	a.approvals.Withdraw()
	if reason != "" {
		a.publish(final)
	}
	switch p := a.phase.(type) {
	case *configuring:
		p.done(agent.ErrExited)
	case *interrupting:
		p.endHeldCalls()
		for _, stop := range p.stops {
			stop(nil)
		}
	case *commanding:
		for _, stop := range p.stops {
			stop(nil)
		}
	case *starting, ready, exited:
		// Nothing waits.
	}
	a.phase = exited{}
	a.turn = ""
	a.calls = nil
	close(a.done)
}

func (a *Agent) Exited() bool {
	_, ok := a.phase.(exited)
	return ok
}

// Reaped is closed once Pi has exited.
func (a *Agent) Reaped() <-chan struct{} {
	return a.reaped
}
