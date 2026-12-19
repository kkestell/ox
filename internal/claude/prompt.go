package claude

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

// Harness starts Claude agents by running command, which stream a summary of
// Claude's thinking when thinkingSummaries is set and load the plugin
// directory plugin when it is not empty. It reads Claude's model
// list once, the first time it checks a model, and refuses a model or effort
// level the list does not offer, both in the configuration and in a session
// it starts.
func Harness(command string, thinkingSummaries bool, plugin string) agent.Harness {
	return harness(command, thinkingSummaries, plugin, limits{startup: agent.StartupLimit, kill: agent.KillAfter})
}

// harness is Harness with its agents and model list held to l.
func harness(command string, thinkingSummaries bool, plugin string, l limits) agent.Harness {
	check := checkEfforts(sync.OnceValues(func() (map[string][]string, error) { return discoverModels(command, l.startup) }))
	return agent.Harness{
		Start: func(options agent.Options) (agent.Agent, error) {
			var efforts []string
			if options.Settings.Effort != "" {
				efforts = []string{options.Settings.Effort}
			}
			if err := check(options.Settings.Model, efforts); err != nil {
				return nil, err
			}
			return start(options, command, thinkingSummaries, plugin, l)
		},
		CheckEfforts:           check,
		TakesThinkingSummaries: true,
		Skills:                 true,
		Ask: func(ctx context.Context, model, effort, instructions, text string) (string, error) {
			return ask(ctx, command, model, effort, instructions, text)
		},
	}
}

// Claude can take several priority:next frames at one boundary. A builtin
// must have its own handoff and no later frame may pass it.
func (a *Agent) Send(input agent.Input) error {
	var direct bool
	switch p := a.phase.(type) {
	case available:
		direct = a.tracker.Len() == 0
	case *prompting:
		head, queued := a.tracker.First()
		direct = !queued || (head.Builtin == "" && input.Builtin == "" && p.sent == a.tracker.Len())
	case starting, startTimedOut, *configuring, timedOut:
	case exited:
		return agent.ErrExited
	}
	if direct && len(a.stops) == 0 {
		if err := a.write(input); err != nil {
			return err
		}
	}
	a.tracker.Accept(input)
	return nil
}

// write writes input to Claude, which holds the agent in prompting until
// Claude reports idle with nothing untaken.
func (a *Agent) write(input agent.Input) error {
	content := input.Content
	if input.Builtin != "" {
		content = "/" + string(input.Builtin)
		if input.Content != "" {
			content += " " + input.Content
		}
	}
	if err := a.input.Prompt(input.MessageID, content, input.Images); err != nil {
		return fmt.Errorf("send prompt to Claude: %w", err)
	}
	if a.tracker.Reported() == agent.StateIdle {
		a.exitDiagnostic = ""
	}
	p, ok := a.phase.(*prompting)
	if !ok {
		p = &prompting{}
		a.phase = p
	}
	p.messageID = input.MessageID
	p.sent++
	return nil
}

// writeNext writes the waiting inputs once no written frame is outstanding. A
// failed write means Claude is exiting, and its exit ends the agent and drops
// every untaken input.
func (a *Agent) writeNext() {
	if p, ok := a.phase.(*prompting); ok && p.sent > 0 {
		return
	}
	if len(a.stops) > 0 {
		return
	}
	for _, in := range a.tracker.NextBatch() {
		if err := a.write(in); err != nil {
			a.onError(err)
			return
		}
	}
}

// ready makes the agent available, once Claude has answered initialize, a
// configuration has ended, or a prompt has been released, and writes the
// first waiting group.
func (a *Agent) ready() {
	a.phase = available{}
	a.writeNext()
}

// Interrupt drops every input not yet written to Claude, then asks Claude to
// stop the running turn and to drop the written input it has not taken.
// Claude ends the turn with an error result and an idle state, which end the
// prompts as usual. After a successful write, done waits until Claude reports
// idle or the agent ends. A failed write reaches done at once. Server tool
// calls end once Claude answers the interrupt or the agent ends, or at once if
// no interrupt needs to be written.
func (a *Agent) Interrupt(endCalls func(), done func(error)) {
	written := 0
	if p, ok := a.phase.(*prompting); ok {
		written = p.sent
	}
	a.tracker.DropFrom(written)
	switch a.phase.(type) {
	case starting, available, *prompting, *configuring:
		if a.tracker.Idle() {
			endCalls()
			done(nil)
			return
		}
	case startTimedOut, timedOut, exited:
		endCalls()
		done(nil)
		return
	}
	request := map[string]any{"subtype": "interrupt"}
	if written > 0 {
		request["cancel_queued"] = true
	}
	requestID := newUUID()
	if err := a.input.Control(requestID, request); err != nil {
		a.stopped = append(a.stopped, stoppedCalls{end: endCalls})
		done(fmt.Errorf("interrupt Claude: %w", err))
		return
	}
	a.stopped = append(a.stopped, stoppedCalls{requestID, endCalls})
	a.stops = append(a.stops, done)
}

// stoppedCalls holds the Ox calls that keep Claude from taking queued input.
// Claude drops that input before acknowledging a successful interrupt. A
// failed write leaves no requestID; the calls wait for Claude's exit.
type stoppedCalls struct {
	requestID string
	end       func()
}

// interruptAnswered ends the tool calls held for this interrupt, if any.
func (a *Agent) interruptAnswered(response controlReply) bool {
	for i, calls := range a.stopped {
		if calls.requestID == "" || calls.requestID != response.RequestID {
			continue
		}
		a.stopped = slices.Delete(a.stopped, i, i+1)
		if response.Subtype != "success" {
			a.onError(fmt.Errorf("Claude refused interrupt (%s): %s", response.Subtype, response.Error))
		}
		calls.end()
		return true
	}
	return false
}

func (a *Agent) settleStops() {
	stops := a.stops
	a.stops = nil
	for _, done := range stops {
		done(nil)
	}
}

// A lifecycle record names one submitted frame. A late cancellation after
// uptake names no outstanding frame and changes nothing.
func (a *Agent) finishFrame(id string, taken bool) {
	p, ok := a.phase.(*prompting)
	first, queued := a.tracker.First()
	if !ok || p.sent == 0 || !queued || first.MessageID != id {
		return
	}
	p.sent--
	if taken {
		a.exitDiagnostic = ""
		p.turn = id
		a.tracker.Take()
	} else {
		a.tracker.DropFirst()
	}
	a.writeNext()
}

// sessionState records Claude's state. Idle with nothing untaken releases a
// prompt, naming the latest input written. Idle ends any stopped turn.
func (a *Agent) sessionState(state string) {
	if state != a.tracker.Reported() {
		a.exitDiagnostic = ""
	}
	if state != agent.StateIdle {
		a.tracker.Report(state, "")
		return
	}
	a.approvals.Withdraw()
	if p, ok := a.phase.(*prompting); ok && p.sent == 0 {
		a.tracker.Report(state, p.messageID)
		a.phase = available{}
	} else {
		a.tracker.Report(state, "")
	}
	a.settleStops()
	if _, ok := a.phase.(available); ok {
		a.writeNext()
	}
}

// publish reports an update, tagged with the client prompt whose turn
// produced it unless it names its prompt itself.
func (a *Agent) publish(update agent.Update) {
	update.Time = time.Now()
	if p, ok := a.phase.(*prompting); ok && update.MessageID == "" {
		update.MessageID = p.turn
	}
	a.onUpdate(update)
}
