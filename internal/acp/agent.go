// Package acp drives an Agent Client Protocol program over stdio, one
// process per Ox session.
package acp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/process"
)

// Extensions is what an ACP program adds to or does differently from ACP.
type Extensions struct {
	Name string         // program name in errors
	Meta map[string]any // _meta of session/new and session/resume
	// LostConversation recognizes a missing conversation on session/resume.
	LostConversation func(jsonrpc.Error) bool
	// Tool returns the name and input Ox shows for a tool call.
	Tool func(ToolCall) (name string, input json.RawMessage)
	// Native classifies a native tool call, given the name and input Tool returns.
	Native func(name string, input json.RawMessage) autocheck.Call
	// OxTool identifies calls to Ox's MCP server, which oxd decides.
	OxTool func(ToolCall) bool
	// Usage reads subscription usage on a separate goroutine after a turn.
	// nil means the program reports none.
	Usage func(agent.ModelEffort) ([]agent.UsageWindow, error)
}

//sumtype:decl
type phase interface{ isPhase() }

type starting struct{ timedOut bool }
type ready struct{}
type clearing struct{ inputID string }
type configuring struct{ done func(error) }
type interrupting struct {
	endCalls []func()
	stops    []func(error)
}
type exited struct{}

func (*starting) isPhase()     {}
func (ready) isPhase()         {}
func (*clearing) isPhase()     {}
func (*configuring) isPhase()  {}
func (*interrupting) isPhase() {}
func (exited) isPhase()        {}

type startupTimeout struct{}

type usageRead struct {
	windows []agent.UsageWindow
	err     error
}

// turn lasts from writing a prompt through its reply. The reply itself
// carries no text, so keep the message chunks with the latest message ID.
type turn struct {
	inputID   string
	messageID string
	text      strings.Builder
	held      map[string]held
	answers   []answer
}

// Agent drives one ACP process. The session goroutine owns every field.
type Agent struct {
	stdin             *json.Encoder
	events            chan agent.Event
	done              chan struct{}
	terminate         func()
	reaped            <-chan struct{}
	ext               Extensions
	options           agent.Options
	phase             phase
	tracker           *agent.Tracker
	approvals         *agent.Approvals
	calls             map[string]func(record)
	nextID            int
	sessionID         string
	modelID, effortID string // option IDs; effortID is empty while the model has no thinking level
	turn              *turn
	published         *agent.ContextUsage
	usage             []agent.UsageWindow
	reading           bool
}

// Start runs cmd, an ACP program on stdio, and drives one session for options.
func Start(cmd *exec.Cmd, ext Extensions, options agent.Options) (*Agent, error) {
	events, done := make(chan agent.Event), make(chan struct{})
	proc, stdin, err := process.Start(cmd, ext.Name, options.SessionID, parse, events, done)
	if err != nil {
		return nil, err
	}
	a := newAgent(stdin, events, done, func() { proc.Terminate(agent.KillAfter) }, proc.Reaped(), ext, options)
	a.begin()
	return a, nil
}

func newAgent(stdin io.Writer, events chan agent.Event, done chan struct{}, terminate func(), reaped <-chan struct{}, ext Extensions, options agent.Options) *Agent {
	a := &Agent{
		stdin: json.NewEncoder(stdin), events: events, done: done, terminate: terminate, reaped: reaped,
		ext: ext, options: options, phase: &starting{}, calls: map[string]func(record){},
	}
	a.tracker = agent.NewTracker(a.publish, options.OnIdle)
	a.approvals = agent.NewApprovals(a.tracker)
	return a
}

func (a *Agent) Events() <-chan agent.Event { return a.events }

func (a *Agent) publish(u agent.Update) {
	u.Time = time.Now()
	if u.MessageID == "" && a.turn != nil {
		u.MessageID = a.turn.inputID
	}
	a.options.OnUpdate(u)
}

// A broken pipe is followed by the process exit, which ends outstanding calls.
func (a *Agent) write(message any) error {
	if err := a.stdin.Encode(message); err != nil {
		err = fmt.Errorf("write to %s: %w", a.ext.Name, err)
		a.options.OnError(err)
		return err
	}
	return nil
}

func (a *Agent) call(method string, params any, reply func(record)) error {
	a.nextID++
	if err := a.write(map[string]any{"jsonrpc": "2.0", "id": a.nextID, "method": method, "params": params}); err != nil {
		return err
	}
	a.calls[strconv.Itoa(a.nextID)] = reply
	return nil
}

func (a *Agent) Handle(event agent.Event) {
	s, starting := a.phase.(*starting)
	switch e := event.(type) {
	case record:
		if starting && s.timedOut {
			return
		}
		switch {
		case e.Method == "":
			if reply := a.calls[string(e.ID)]; reply != nil {
				delete(a.calls, string(e.ID))
				reply(e)
			}
		case e.ID != nil:
			if e.Method == "session/request_permission" {
				a.permission(e)
			} else {
				a.options.OnError(fmt.Errorf("%s requested unknown method %s", a.ext.Name, e.Method))
				a.write(jsonrpc.Failure(e.ID, jsonrpc.MethodNotFound, "Method not found"))
			}
		case e.Method == "session/update":
			a.update(e.Params)
		}
	case plainText:
		a.options.OnError(fmt.Errorf("%s wrote a line that is not JSON: %s", a.ext.Name, e))
	case usageRead:
		a.reading = false
		if e.err != nil {
			a.options.OnError(fmt.Errorf("read %s usage: %w", a.ext.Name, e.err))
		} else if len(e.windows) > 0 {
			update := agent.UsageUpdate(e.windows)
			if !slices.Equal(update.Usage, a.usage) {
				a.usage = update.Usage
				a.publish(update)
			}
		}
	case startupTimeout:
		if starting && !s.timedOut {
			s.timedOut = true
			a.terminate()
		}
	case process.Exit:
		a.exit(e)
	}
}

func (a *Agent) begin() {
	a.call("initialize", map[string]any{
		"protocolVersion": 1, "clientCapabilities": struct{}{},
		"clientInfo": map[string]string{"name": "ox", "version": "1"},
	}, a.initialized)
	time.AfterFunc(agent.StartupLimit, func() {
		select {
		case a.events <- startupTimeout{}:
		case <-a.done:
		}
	})
}

func (a *Agent) initialized(r record) {
	if r.Error != nil {
		a.giveUp(r.Error.Message)
		return
	}
	var init struct {
		ProtocolVersion int `json:"protocolVersion"`
	}
	if json.Unmarshal(r.Result, &init) != nil || init.ProtocolVersion != 1 {
		a.broke("expected protocol version 1")
		return
	}
	params := a.newSessionParams()
	method := "session/new"
	if a.options.Resume != "" {
		method = "session/resume"
		params["sessionId"] = a.options.Resume
	}
	a.call(method, params, a.started)
}

func (a *Agent) newSessionParams() map[string]any {
	mcp := a.options.MCP
	env := []map[string]string{}
	for _, name := range slices.Sorted(maps.Keys(mcp.Env)) {
		env = append(env, map[string]string{"name": name, "value": mcp.Env[name]})
	}
	return map[string]any{
		"cwd": a.options.Workspace, "_meta": a.ext.Meta,
		"mcpServers": []map[string]any{{"name": mcp.Name, "command": mcp.Command, "args": []string{}, "env": env}},
	}
}

func (a *Agent) started(r record) {
	if r.Error != nil {
		if a.options.Resume != "" && a.ext.LostConversation(*r.Error) {
			a.options.OnError(errors.New(r.Error.Message))
			a.options.OnResumable("")
			a.giveUp(agent.LostConversation(a.ext.Name))
		} else {
			a.giveUp(r.Error.Message)
		}
		return
	}
	a.sessionConfigured(r, a.options.Resume, func() {
		a.phase = ready{}
		a.writeNext()
	})
}

func (a *Agent) sessionConfigured(r record, resume string, done func()) {
	var c configuration
	if json.Unmarshal(r.Result, &c) != nil {
		a.broke("invalid session configuration")
		return
	}
	a.modelID, a.effortID = c.option("model").ID, c.option("thought_level").ID
	if a.modelID == "" {
		a.broke("expected a model config option")
		return
	}
	a.sessionID = resume
	if a.sessionID == "" {
		if c.SessionID == "" {
			a.broke("session/new returned no sessionId")
			return
		}
		a.sessionID = c.SessionID
		a.options.OnResumable(a.sessionID)
	}
	a.selectSettings(true, a.options.Settings.ModelEffort(), func(_ agent.ModelEffort, err error) {
		if err != nil {
			a.giveUp(err.Error())
			return
		}
		done()
	})
}

func (a *Agent) Snapshot() agent.Snapshot {
	return agent.Snapshot{State: a.tracker.State(), Approvals: a.approvals.Pending(), Queued: a.tracker.Queued()}
}

func (a *Agent) Idle() bool {
	_, ok := a.phase.(ready)
	return ok && a.turn == nil && a.tracker.Idle()
}

func (a *Agent) Parkable() bool { return a.Idle() }

// Send queues inputs in order. Writing a prompt takes it immediately: ACP
// does not echo it or acknowledge it before the turn ends.
func (a *Agent) Send(in agent.Input) error {
	if a.Exited() {
		return agent.ErrExited
	}
	if a.Idle() && in.Builtin == "" {
		if err := a.prompt([]agent.Input{in}); err != nil {
			return err
		}
		a.tracker.Accept(in)
		a.tracker.Take()
		return nil
	}
	a.tracker.Accept(in)
	a.writeNext()
	return nil
}

func (a *Agent) writeNext() {
	if _, ok := a.phase.(ready); !ok || a.turn != nil {
		return
	}
	for in, ok := a.tracker.First(); ok; in, ok = a.tracker.First() {
		if in.Builtin == agent.Clear {
			a.clear(in)
			return
		}
		if in.Builtin != "" {
			a.tracker.Refuse(0, a.ext.Name+" does not run /"+string(in.Builtin))
			continue
		}
		batch := a.tracker.NextBatch()
		if a.prompt(batch) == nil {
			for range batch {
				a.tracker.Take()
			}
		}
		return
	}
}

func (a *Agent) clear(in agent.Input) {
	a.tracker.Take()
	a.phase = &clearing{in.MessageID}
	a.call("session/new", a.newSessionParams(), a.cleared)
}

func (a *Agent) cleared(r record) {
	finish := func(result agent.Result) {
		a.publish(agent.Update{Type: agent.UpdateResult, MessageID: a.phase.(*clearing).inputID, Result: &result})
		if !result.IsError && a.published != nil {
			a.published = nil
			a.publish(agent.ContextUpdate(nil))
		}
		a.phase = ready{}
		a.tracker.Report(agent.StateIdle, "")
		a.writeNext()
	}
	if r.Error != nil {
		finish(agent.Result{Text: r.Error.Message, IsError: true})
		return
	}
	a.sessionConfigured(r, "", func() { finish(agent.Result{Text: "Conversation cleared"}) })
}

func (a *Agent) prompt(batch []agent.Input) error {
	blocks := []map[string]any{}
	for _, in := range batch {
		if in.Content != "" {
			blocks = append(blocks, map[string]any{"type": "text", "text": in.Content})
		}
		for _, image := range in.Images {
			blocks = append(blocks, map[string]any{"type": "image", "mimeType": image.MimeType, "data": image.Data})
		}
	}
	if err := a.call("session/prompt", map[string]any{"sessionId": a.sessionID, "prompt": blocks}, a.answered); err != nil {
		return err
	}
	a.turn = &turn{inputID: batch[len(batch)-1].MessageID, held: map[string]held{}}
	return nil
}

func (a *Agent) update(params json.RawMessage) {
	var event sessionUpdate
	if json.Unmarshal(params, &event) != nil || event.SessionID != a.sessionID || a.turn == nil {
		return
	}
	u := event.Update
	switch u.SessionUpdate {
	case "agent_message_chunk", "agent_thought_chunk":
		var content block
		if json.Unmarshal(u.Content, &content) != nil || content.Type != "text" {
			return
		}
		if u.SessionUpdate == "agent_thought_chunk" {
			a.publish(agent.Update{Type: agent.UpdateReasoningDelta, Text: content.Text})
			return
		}
		if u.MessageID != a.turn.messageID {
			a.turn.messageID = u.MessageID
			a.turn.text.Reset()
		}
		a.turn.text.WriteString(content.Text)
		a.publish(agent.Update{Type: agent.UpdateTextDelta, Text: content.Text})
	case "tool_call":
		name, input := a.ext.Tool(u.ToolCall)
		a.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: u.ToolCallID, ToolName: name, Input: input})
	case "tool_call_update":
		_, stopping := a.phase.(*interrupting)
		if u.Status == "completed" || u.Status == "failed" && !stopping {
			a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: u.ToolCallID, Result: &agent.Result{Text: u.resultText(), IsError: u.Status == "failed"}})
		}
	case "usage_update":
		usage := agent.ContextUsage{Tokens: u.Used, Window: u.Size}
		if a.published == nil || *a.published != usage {
			a.published = &usage
			a.publish(agent.ContextUpdate(&usage))
		}
	}
}

func (a *Agent) answered(r record) {
	var reply struct {
		StopReason string `json:"stopReason"`
	}
	var result agent.Result
	if r.Error != nil {
		result = agent.Result{Text: r.Error.Message, IsError: true}
	} else {
		json.Unmarshal(r.Result, &reply)
		switch reply.StopReason {
		case "end_turn":
			result.Text = a.turn.text.String()
		case "cancelled":
			result = agent.Result{Text: "Interrupted", IsError: true, Interrupted: true}
		default:
			result = agent.Result{Text: a.ext.Name + " stopped: " + reply.StopReason, IsError: true}
		}
	}
	a.approvals.Withdraw()
	a.publish(agent.Update{Type: agent.UpdateResult, Result: &result})
	p, stopping := a.phase.(*interrupting)
	if stopping {
		for _, end := range p.endCalls {
			end()
		}
	}
	a.tracker.Report(agent.StateIdle, "")
	a.turn = nil
	if stopping {
		for _, done := range p.stops {
			done(nil)
		}
		a.phase = ready{}
	}
	a.readUsage()
	a.writeNext()
}

func (a *Agent) readUsage() {
	read := a.ext.Usage
	if read == nil || a.reading {
		return
	}
	a.reading = true
	settings := a.options.Settings.ModelEffort()
	go func() {
		windows, err := read(settings)
		select {
		case a.events <- usageRead{windows, err}:
		case <-a.done:
		}
	}()
}

// Interrupt waits for the prompt's reply before ending the stopped turn's
// server calls. Answering those calls earlier can release the turn.
func (a *Agent) Interrupt(endCalls func(), done func(error)) {
	a.tracker.DropFrom(0)
	if a.turn == nil {
		endCalls()
		done(nil)
		return
	}
	if p, ok := a.phase.(*interrupting); ok {
		p.endCalls = append(p.endCalls, endCalls)
		p.stops = append(p.stops, done)
		return
	}
	a.phase = &interrupting{endCalls: []func(){endCalls}, stops: []func(error){done}}
	a.write(jsonrpc.Notify("session/cancel", map[string]string{"sessionId": a.sessionID}))
	for _, id := range a.approvals.Withdraw() {
		a.cancelPermission(a.turn.held[id].id)
	}
	clear(a.turn.held)
}

func (a *Agent) SetPermissionMode(mode agent.PermissionMode) error {
	if mode != a.options.Settings.PermissionMode {
		a.options.Settings.PermissionMode = mode
		a.options.OnConfigured(a.options.Settings)
	}
	return nil
}

// SetDirectory takes effect at once: Ox routes each permission request by
// the directory it holds then.
func (a *Agent) SetDirectory(dir string) { a.options.Directory = dir }

func (a *Agent) Configure(change agent.ModelEffort, done func(error)) {
	if change == a.options.Settings.ModelEffort() {
		done(nil)
		return
	}
	a.phase = &configuring{done: done}
	a.selectSettings(change.Model != a.options.Settings.Model, change, a.configured)
}

// The model can reset the thinking level or, for a model without one, remove
// it. Set the level last, and only when want has one, retaining the last
// successful reply even if the program refuses the next step.
func (a *Agent) selectSettings(setModel bool, want agent.ModelEffort, done func(agent.ModelEffort, error)) {
	actual := a.options.Settings.ModelEffort()
	set := func(id, value string, next func()) {
		a.call("session/set_config_option", map[string]string{"sessionId": a.sessionID, "configId": id, "value": value}, func(r record) {
			if r.Error != nil {
				done(actual, errors.New(r.Error.Message))
				return
			}
			var c configuration
			if json.Unmarshal(r.Result, &c) != nil {
				a.broke("invalid session configuration")
				return
			}
			level := c.option("thought_level")
			actual = agent.ModelEffort{Model: c.option("model").CurrentValue, Effort: level.CurrentValue}
			a.effortID = level.ID
			next()
		})
	}
	effort := func() {
		switch {
		case want.Effort == "":
			done(actual, a.check(actual, want))
		case a.effortID == "":
			done(actual, fmt.Errorf("%s offers no thinking level for model %s", a.ext.Name, actual.Model))
		default:
			set(a.effortID, want.Effort, func() { done(actual, a.check(actual, want)) })
		}
	}
	if setModel {
		set(a.modelID, want.Model, effort)
	} else {
		effort()
	}
}

func (a *Agent) check(actual, want agent.ModelEffort) error {
	if actual.Model != want.Model {
		return fmt.Errorf("%s selected model %s instead of %s", a.ext.Name, actual.Model, want.Model)
	}
	if actual.Effort != want.Effort {
		return fmt.Errorf("%s selected thinking level %s instead of %s", a.ext.Name, actual.Effort, want.Effort)
	}
	return nil
}

func (a *Agent) configured(actual agent.ModelEffort, err error) {
	if actual != a.options.Settings.ModelEffort() {
		a.options.Settings = a.options.Settings.With(actual)
		a.options.OnConfigured(a.options.Settings)
	}
	p := a.phase.(*configuring)
	a.phase = ready{}
	p.done(err)
	a.writeNext()
}

func (a *Agent) broke(detail string) { a.giveUp(a.ext.Name + " broke its protocol: " + detail) }

func (a *Agent) giveUp(reason string) {
	a.terminate()
	a.end(reason)
}

func (a *Agent) Stop() {
	a.giveUp(a.tracker.StopReason(a.ext.Name))
}

func (a *Agent) exit(e process.Exit) {
	reason := a.ext.Name + " exited"
	if e.Err != nil {
		reason += ": " + e.Err.Error()
	}
	if s, ok := a.phase.(*starting); ok {
		switch {
		case s.timedOut:
			reason = a.ext.Name + " did not answer within one minute"
		case e.Stderr != "":
			a.end(e.Stderr)
			return
		}
	}
	if e.Stderr != "" {
		reason += "\n" + e.Stderr
	}
	a.end(reason)
}

func (a *Agent) end(reason string) {
	a.approvals.Withdraw()
	var id string
	if a.turn != nil {
		id = a.turn.inputID
	} else if p, ok := a.phase.(*clearing); ok {
		id = p.inputID
	}
	final := a.tracker.End(reason, id)
	if reason != "" {
		a.publish(final)
	}
	switch p := a.phase.(type) {
	case *configuring:
		p.done(agent.ErrExited)
	case *interrupting:
		for _, end := range p.endCalls {
			end()
		}
		for _, done := range p.stops {
			done(nil)
		}
	case *starting, *clearing, ready, exited:
	}
	a.phase = exited{}
	a.turn = nil
	a.calls = nil
	close(a.done)
}

func (a *Agent) Exited() bool {
	_, ok := a.phase.(exited)
	return ok
}

func (a *Agent) Reaped() <-chan struct{} { return a.reaped }
