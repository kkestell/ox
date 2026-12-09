package engine

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/ur/wire"
)

// turn is the running turn. Canceling its context ends its request or command.
// A turn runs one goroutine at a time and leaves the step that started it only
// once the goroutine's last event arrives or the turn ends, so output for the
// running turn is for its current step.
type turn struct {
	start  int // the conversation's length when the turn began; later entries are the turn's
	ctx    context.Context
	cancel context.CancelFunc
	step   step
}

// step is what the turn waits on.
//
//sumtype:decl
type step interface{ isStep() }

// pending is the response's calls not yet answered: call, the one the step
// waits on, then rest, oldest first.
type pending struct {
	call toolCall
	rest []toolCall
}

// streaming waits on the request.
type streaming struct{}

// asking waits on the approval of call. allow runs the call as the approval
// card showed it.
type asking struct {
	pending
	allow     func() error
	requestID string
}

// judging waits on the decision model's answer about call's command.
type judging struct {
	pending
	command shellCommand
}

// executing waits on call's command.
type executing struct{ pending }

// calling waits on the answer to call, a call of one of Ox's tools written as
// request id.
type calling struct {
	pending
	id int
}

func (streaming) isStep()  {}
func (*asking) isStep()    {}
func (*judging) isStep()   {}
func (*executing) isStep() {}
func (*calling) isStep()   {}

// delta is a chunk's reply text and reasoning fragments streamed for a turn.
type delta struct {
	turn      *turn
	text      string
	reasoning []reasoningDetail
}

// streamed ends a turn's request, with the response's tool calls or the error
// that ended it early.
type streamed struct {
	turn  *turn
	calls []toolCall
	err   error
}

// ran ends a turn's command, whose process group has been killed and reaped.
type ran struct {
	turn    *turn
	outcome outcome
}

// judged ends a turn's judgment: whether its command runs, or the error that
// kept the model from answering.
type judged struct {
	turn *turn
	runs bool
	err  error
}

// begin starts a turn with the queued inputs. A built-in runs on its own at
// the turn boundary. Ordinary inputs may join a running turn at its next
// request, until a built-in blocks the queue.
func (e *engine) begin() error {
	ctx, cancel := context.WithCancel(context.Background())
	e.turn = &turn{start: len(e.conv.entries), ctx: ctx, cancel: cancel}
	if e.queued[0].Builtin == "" {
		return e.request()
	}
	switch command := e.take().Builtin; command {
	case agent.Clear:
		if err := e.clear(); err != nil {
			return err
		}
	case agent.Compact:
		return errors.New("Ur does not support /compact")
	default:
		return fmt.Errorf("Ur has no built-in command %q", command)
	}
	e.finish(agent.Result{Text: "Conversation cleared"})
	return nil
}

// take reports and removes the oldest queued input.
func (e *engine) take() wire.Input {
	in := e.queued[0]
	e.queued = e.queued[1:]
	e.emit(wire.Event{Type: wire.EventTaken, MessageID: in.MessageID})
	return in
}

// request takes queued model inputs up to the first built-in and posts the
// next request, built from Ur's instructions, read now, and the conversation,
// with the current settings. The instructions are not part of the saved
// conversation.
func (e *engine) request() error {
	for len(e.queued) > 0 && e.queued[0].Builtin == "" {
		in := e.take()
		var images []string
		for _, image := range in.Images {
			images = append(images, dataURL(image.MimeType, image.Data))
		}
		if err := e.save(message{Role: "user", Content: content{Text: in.Content, Images: images}}); err != nil {
			return fmt.Errorf("Ur could not save the prompt: %w", err)
		}
	}
	var oxSession, sessionInstructions string
	if e.ox != nil {
		oxSession, sessionInstructions = e.ox.sessionID, e.ox.instructions
	}
	system, err := instructions(e.workspace, oxSession, sessionInstructions, time.Now())
	if err != nil {
		return fmt.Errorf("Ur could not read AGENTS.md: %w", err)
	}
	messages := append([]message{{Role: "system", Content: content{Text: system}}}, e.conv.messages(e.turn.start)...)
	body := e.client.body(e.settings, messages, e.tools())
	t := e.turn
	t.step = streaming{}
	go func() {
		calls, err := e.client.post(t.ctx, body, func(text string, reasoning []reasoningDetail) { e.deliver(delta{t, text, reasoning}) })
		e.deliver(streamed{t, calls, err})
	}()
	return nil
}

// onDelta saves a delta, then publishes it.
func (e *engine) onDelta(ev delta) error {
	if ev.turn != e.turn {
		return nil
	}
	if err := e.save(message{Role: "assistant", Content: content{Text: ev.text}, ReasoningDetails: ev.reasoning}); err != nil {
		return fmt.Errorf("Ur could not save the reply: %w", err)
	}
	var reasoning []byte
	for _, d := range ev.reasoning {
		reasoning = append(reasoning, d.display()...)
	}
	if len(reasoning) > 0 {
		e.publish(agent.Update{Type: agent.UpdateReasoningDelta, Text: string(reasoning)})
	}
	if ev.text != "" {
		e.publish(agent.Update{Type: agent.UpdateTextDelta, Text: ev.text})
	}
	return nil
}

// onStreamed ends the turn with the reply when the response made no calls,
// and otherwise saves its calls and takes them up.
func (e *engine) onStreamed(ev streamed) error {
	if ev.turn != e.turn {
		return nil
	}
	switch {
	case ev.err != nil:
		return ev.err
	case len(ev.calls) == 0:
		e.finish(agent.Result{Text: e.conv.reply()})
		return nil
	}
	if err := e.save(message{Role: "assistant", ToolCalls: ev.calls}); err != nil {
		return fmt.Errorf("Ur could not save the reply: %w", err)
	}
	return e.next(ev.calls)
}

// onRan answers a command's call when its turn is running.
func (e *engine) onRan(ev ran) error {
	if ev.turn != e.turn {
		return nil
	}
	return e.answer(e.turn.step.(*executing).pending, ev.outcome)
}

// onAnswered answers the call the turn waits on with the forwarder's answer
// to it. Any other answer is to a call whose turn an interrupt or stop ended.
func (e *engine) onAnswered(ev answered) error {
	if e.turn == nil {
		return nil
	}
	if s, ok := e.turn.step.(*calling); ok && s.id == ev.id {
		return e.answer(s.pending, ev.outcome)
	}
	return nil
}

// parsedCall is a tool call with its arguments checked.
//
//sumtype:decl
type parsedCall interface {
	// shown is the call's arguments as the transcript shows them.
	shown() json.RawMessage
}

// shellCall is a shell call.
type shellCall struct{ command shellCommand }

// viewImageCall is a view_image call of the image file at path.
type viewImageCall struct{ path string }

// oxCall is a call of one of Ox's tools, whose arguments are one JSON object.
type oxCall struct{ arguments json.RawMessage }

// invalidCall is a call of a tool Ur lacks, or with arguments its tool
// refuses. input is its arguments if they are one JSON object, and otherwise
// an empty object.
type invalidCall struct {
	input json.RawMessage
	err   error
}

func (c shellCall) shown() json.RawMessage {
	input, _ := json.Marshal(c.command) // strings and integers always marshal
	return input
}

func (c viewImageCall) shown() json.RawMessage {
	input, _ := json.Marshal(map[string]string{"path": c.path}) // strings always marshal
	return input
}

func (c oxCall) shown() json.RawMessage      { return c.arguments }
func (c invalidCall) shown() json.RawMessage { return c.input }

// parse checks call's arguments against the tool it names.
func (e *engine) parse(call toolCall) parsedCall {
	name, arguments := call.Function.Name, call.Function.Arguments
	var err error
	switch {
	case e.ox.offers(name):
		if object, ok := jsonObject(arguments); ok {
			return oxCall{object}
		}
		err = errors.New("arguments: must be one JSON object")
	case name == "shell":
		var command shellCommand
		if command, err = parseShell(arguments); err == nil {
			return shellCall{command}
		}
	case name == "view_image":
		var path string
		if path, err = parseViewImage(arguments); err == nil {
			return viewImageCall{path}
		}
	default:
		err = fmt.Errorf("Ur has no tool %q", name)
	}
	input, _ := jsonObject(arguments)
	return invalidCall{input, err}
}

// next takes up calls, the response's calls not yet answered, oldest first,
// and posts the next request once every call is answered. An invalid call is
// answered at once. A view_image call is answered at once with the image it
// names, read on the loop goroutine, so no interrupt or stop lands between the
// call and its answer. A shell call, and a call of one of Ox's tools, takes
// autocheck.Route's verdict.
func (e *engine) next(calls []toolCall) error {
	if len(calls) == 0 {
		return e.request()
	}
	p := pending{call: calls[0], rest: calls[1:]}
	name := p.call.Function.Name
	parsed := e.parse(p.call)
	e.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: p.call.ID, ToolName: name, Input: parsed.shown()})
	mode := e.settings.PermissionMode
	switch c := parsed.(type) {
	case invalidCall:
		return e.answer(p, outcome{text: c.err.Error(), isError: true})
	case viewImageCall:
		return e.answer(p, readImage(e.workspace, c.path))
	case oxCall:
		call := autocheck.Approved
		if e.ox.asks(name) {
			call = autocheck.OxTool
		}
		if autocheck.Route(mode, call, e.workspace) == autocheck.Ask {
			e.ask(p, c.arguments, func() error { return e.forward(p, c.arguments) })
			return nil
		}
		return e.forward(p, c.arguments)
	case shellCall:
		switch autocheck.Route(mode, autocheck.Shell(c.command.Command), e.workspace) {
		case autocheck.Run:
			return e.execute(p, c.command)
		case autocheck.Judge:
			return e.judge(p, c.command)
		case autocheck.Ask:
			e.askShell(p, c.command)
		}
	}
	return nil
}

// askShell asks the user about command, p's call's arguments, which runs if
// allowed.
func (e *engine) askShell(p pending, command shellCommand) {
	e.ask(p, command, func() error { return e.execute(p, command) })
}

// ask publishes input, p's call's arguments as the card shows them, as an
// approval for the user, which runs allow if allowed.
func (e *engine) ask(p pending, input any, allow func() error) {
	s := &asking{pending: p, allow: allow, requestID: rand.Text()}
	e.turn.step = s
	e.state(agent.StateRequiresAction)
	request, _ := json.Marshal(map[string]any{"tool_name": p.call.Function.Name, "input": input, "tool_use_id": p.call.ID}) // strings and valid JSON always marshal
	e.publish(agent.Update{Type: agent.UpdateApproval, RequestID: s.requestID, ToolName: p.call.Function.Name, Request: request})
}

// judge asks the decision model about command, p's call's arguments, on its
// own goroutine, which delivers judged. The model sees the workspace's
// AGENTS.md and the conversation's latest user messages and actions before
// the call. A workspace whose AGENTS.md cannot be read sends the command to
// the user.
func (e *engine) judge(p pending, command shellCommand) error {
	agents, err := readAgents(e.workspace)
	if err != nil {
		fmt.Fprintf(e.stderr, "read AGENTS.md for Auto: %v\n", err)
		e.askShell(p, command)
		return nil
	}
	messages, actions := e.conv.recent(p.call.ID)
	s := autocheck.Situation{
		Instructions: agents, Dir: e.workspace, UserMessages: messages, RecentActions: actions,
		Action: autocheck.Action{Tool: "shell", Command: command.Command},
	}
	t := e.turn
	t.step = &judging{p, command}
	go func() {
		runs, err := e.decider.Runs(t.ctx, s)
		e.deliver(judged{t, runs, err})
	}()
	return nil
}

// onJudged runs the command the model cleared when its turn is running, and
// otherwise asks the user.
func (e *engine) onJudged(ev judged) error {
	if ev.turn != e.turn {
		return nil
	}
	s := e.turn.step.(*judging)
	if ev.runs {
		return e.execute(s.pending, s.command)
	}
	if ev.err != nil {
		fmt.Fprintf(e.stderr, "judge a shell command: %v\n", ev.err)
	}
	e.askShell(s.pending, s.command)
	return nil
}

// jsonObject is a call's arguments, and whether they are one JSON object.
// Arguments that are not become an empty object.
func jsonObject(arguments string) (json.RawMessage, bool) {
	var object map[string]json.RawMessage
	if json.Unmarshal([]byte(arguments), &object) != nil || object == nil {
		return json.RawMessage("{}"), false
	}
	return json.RawMessage(arguments), true
}

// decodeArguments decodes a call's arguments, which must be one JSON object
// with only the fields v has, into v.
func decodeArguments(arguments string, v any) error {
	decoder := json.NewDecoder(strings.NewReader(arguments))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(v); err != nil {
		return fmt.Errorf("arguments: %w", err)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("arguments: trailing data after the JSON object")
	}
	return nil
}

// forward writes p's call, a call of one of Ox's tools with arguments, to the
// forwarder, and waits on its answer.
func (e *engine) forward(p pending, arguments json.RawMessage) error {
	id, err := e.ox.call(p.call.Function.Name, arguments)
	if err != nil {
		return e.answer(p, outcome{text: "Could not reach ox-mcp: " + err.Error(), isError: true})
	}
	e.turn.step = &calling{pending: p, id: id}
	return nil
}

// execute runs command, p's call's arguments, on its own goroutine, which
// delivers its outcome.
func (e *engine) execute(p pending, command shellCommand) error {
	sh, err := startShell(e.turn.ctx, e.workspace, command)
	if err != nil {
		return e.answer(p, outcome{text: "Could not start bash: " + err.Error(), isError: true})
	}
	t := e.turn
	t.step = &executing{p}
	e.shells.Add(1)
	go func() {
		o := sh.wait()
		e.shells.Done()
		e.deliver(ran{t, o})
	}()
	return nil
}

// answer publishes and saves p's call's outcome and takes up the rest. The
// outcome's images travel beside the update and are saved as data URLs in the
// tool entry. An outcome that cannot be saved is published, then ends the
// turn.
func (e *engine) answer(p pending, o outcome) error {
	var wired []wire.Image
	var urls []string
	for _, image := range o.images {
		wired = append(wired, wire.Image{MimeType: image.MimeType, Data: image.Data})
		urls = append(urls, dataURL(image.MimeType, image.Data))
	}
	update := agent.Update{Type: agent.UpdateToolResult, ToolUseID: p.call.ID, Result: &agent.Result{Text: o.text, IsError: o.isError}}
	e.emit(wire.Event{Type: wire.EventUpdate, Update: &update, Images: wired})
	if err := e.save(message{Role: "tool", ToolCallID: p.call.ID, Content: content{Text: o.text, Images: urls}}); err != nil {
		return fmt.Errorf("Ur could not save the command's result: %w", err)
	}
	return e.next(p.rest)
}

// approve answers the pending call's approval when it names it. Allow runs
// the call the card showed; deny tells the model the user's message.
func (e *engine) approve(a approval) error {
	var s *asking
	if e.turn != nil {
		s, _ = e.turn.step.(*asking)
	}
	if s == nil || s.requestID != a.requestID {
		return nil
	}
	e.state(agent.StateRunning)
	if a.allow {
		return s.allow()
	}
	denied := "The user denied this command: "
	if e.ox.offers(s.call.Function.Name) {
		denied = "The user denied this call: "
	}
	return e.answer(s.pending, outcome{text: denied + a.message, isError: true})
}

// finish ends the running turn with result.
func (e *engine) finish(result agent.Result) {
	e.publish(agent.Update{Type: agent.UpdateResult, Result: &result})
	e.state(agent.StateIdle)
	e.turn.cancel()
	e.turn = nil
}

// fail ends the running turn with err, a step's error.
func (e *engine) fail(err error) {
	e.finish(agent.Result{Text: err.Error(), IsError: true})
}

// interrupt drops every queued input and ends the turn at once. A call it
// leaves without a result is answered with stopped in the next request, and
// the client shows it stopped.
func (e *engine) interrupt() {
	for _, in := range e.queued {
		e.emit(wire.Event{Type: wire.EventDropped, MessageID: in.MessageID})
	}
	e.queued = nil
	if e.turn != nil {
		if s, ok := e.turn.step.(*asking); ok {
			e.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: s.requestID})
		}
		e.finish(agent.Result{Text: "Interrupted", IsError: true, Interrupted: true})
	}
	e.emit(wire.Event{Type: wire.EventInterrupted})
}
