package claude

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
)

// phase is what Ox is doing with the process, tracked separately from
// Claude's reported state. Each phase's fields exist only while the agent is
// in it.
//
//sumtype:decl
type phase interface{ isPhase() }

type available struct{}
type exited struct{}

// starting holds the agent from spawn until Claude answers initialize, the
// start fails, or Ox stops the agent.
type starting struct{}

// prompting lasts from the first write until Claude reports idle with no
// outstanding frames.
type prompting struct {
	sent      int    // queued inputs already written to Claude
	messageID string // the latest input written, which the releasing update names
	turn      string // the client input whose turn is running, until its result
}

// configuring holds the agent while control requests are in flight, one at a
// time: the first of requests, under requestID.
type configuring struct {
	requests  []control
	requestID string
	done      func(error)
}

// timedOut holds the agent after a control request went unanswered and Ox
// asked the process to exit. The configuration fails with err once it has.
type timedOut struct {
	done func(error)
	err  error
}

// startTimedOut holds the agent after Claude did not answer initialize
// within limit: Ox gave up on the start and asked the process to exit, and
// the exit normally ends the start.
type startTimedOut struct{ limit time.Duration }

func (available) isPhase()     {}
func (exited) isPhase()        {}
func (starting) isPhase()      {}
func (startTimedOut) isPhase() {}
func (*prompting) isPhase()    {}
func (*configuring) isPhase()  {}
func (timedOut) isPhase()      {}

type Agent struct {
	proc   *process.Process
	input  *writer
	events chan agent.Event
	done   chan struct{} // closed when the agent ends, so late timers and output deliver nothing

	phase phase
	// tracker holds every input Claude has not taken, oldest first, and
	// Claude's reported state.
	tracker          *agent.Tracker
	approvals        *agent.Approvals
	stops            []func(error)  // interrupts written whose turn has not ended
	stopped          []stoppedCalls // interrupts' Ox calls not yet answered
	settings         agent.Settings // the settings the process is using
	onUpdate         func(agent.Update)
	onResumable      func(string)
	onConfigured     func(agent.Settings)
	onError          func(error)
	conversationID   string // most recently reported on stdout
	resumable        string // token last passed to OnResumable, or supplied at startup
	resumePending    bool   // a resume attempted at spawn is not yet confirmed by conversation output
	streamedText     bool   // the current turn published a text delta
	mayHaveSchedules bool   // a scheduled or restored job may be pending; a Stop report settles it
	// exitDiagnostic is the last plain stdout line or structured startup
	// failure, cleared by successful initialize, a write while Claude is idle,
	// command uptake, a reported transition to running or idle, or a turn result.
	exitDiagnostic string
	launch         string           // where the process runs, which relative paths start from
	directory      string           // where the session works, for Auto's file checks
	killAfter      time.Duration    // how long the process has to exit once asked, before it is killed
	windows        map[string]int64 // each model's context window, from results
	// latest is the model and context of the latest main-thread assistant
	// message.
	latest struct {
		model  string
		tokens int64
	}
	context agent.ContextUsage // the context update last published
}

type controlTimeout struct{ requestID string }

// startupTimeout fires when Claude has had limit to answer initialize.
type startupTimeout struct{ limit time.Duration }

// initializeRequest is Claude's handshake. It declares Stop to receive
// pending schedules at the end of each completed turn.
const initializeRequest = `{"subtype":"initialize","hooks":{"Stop":[{"hookCallbackIds":["stop"]}]}}`

// start launches Claude by running command and returns the agent starting,
// before Claude has answered initialize. With thinkingSummaries, Claude
// streams a summary of its thinking. A plugin that is not empty is a plugin
// directory Claude loads. Claude has l.startup to answer initialize.
func start(options agent.Options, command string, thinkingSummaries bool, plugin string, l limits) (agent.Agent, error) {
	sessionID, resume := options.Resume, options.Resume != ""
	if !resume {
		sessionID = newUUID()
	}
	events, done := make(chan agent.Event), make(chan struct{})
	proc, input, err := startProcess(command, plugin, options.Workspace, options.SessionID, sessionID, resume, thinkingSummaries, options.Settings, options.MCP, events, done)
	if err != nil {
		return nil, err
	}
	a := newAgent(input, events, done, proc, options, l.kill)
	// A failed write means Claude has exited or is exiting; its exit ends
	// the start.
	if err := input.Control("initialize", json.RawMessage(initializeRequest)); err != nil {
		a.onError(fmt.Errorf("initialize Claude: %w", err))
	}
	a.after(l.startup, startupTimeout{l.startup})
	return a, nil
}

// newAgent is the agent of the running process proc, starting, whose output
// arrives on events until done is closed and whose input is input. The
// process has killAfter to exit once asked before it is killed.
func newAgent(input *writer, events chan agent.Event, done chan struct{}, proc *process.Process, options agent.Options, killAfter time.Duration) *Agent {
	a := &Agent{
		proc: proc, input: input, events: events, done: done,
		phase:    starting{},
		settings: options.Settings, onUpdate: options.OnUpdate, onConfigured: options.OnConfigured, onError: options.OnError,
		onResumable: options.OnResumable, resumable: options.Resume, resumePending: options.Resume != "",
		launch:    options.Workspace,
		directory: options.Directory,
		killAfter: killAfter, windows: map[string]int64{},
	}
	if a.resumePending {
		// --resume restores only the jobs of main-thread CronCreate calls.
		called, err := options.Called("CronCreate")
		if err != nil {
			a.onError(fmt.Errorf("read history: %w", err))
		}
		a.mayHaveSchedules = called
	}
	a.tracker = agent.NewTracker(a.publish, options.OnIdle)
	a.approvals = agent.NewApprovals(a.tracker)
	return a
}

func (a *Agent) Events() <-chan agent.Event {
	return a.events
}

func (a *Agent) Handle(event agent.Event) {
	switch e := event.(type) {
	case message:
		a.handleOutput(e)
	case plainText:
		a.exitDiagnostic = string(e)
	case process.Exit:
		a.exit(e)
	case controlTimeout:
		a.controlTimedOut(e.requestID)
	case startupTimeout:
		if _, ok := a.phase.(starting); ok {
			a.proc.Terminate(a.killAfter)
			a.phase = startTimedOut(e)
		}
	}
}

func (a *Agent) after(d time.Duration, event agent.Event) {
	time.AfterFunc(d, func() {
		select {
		case a.events <- event:
		case <-a.done:
		}
	})
}

func (a *Agent) handleOutput(m message) {
	// Initialize acknowledges the control request, not the saved transcript.
	// A missing-conversation result must not make that transcript resumable.
	if reason := m.missingConversationReason(); a.resumePending && reason != "" {
		a.resumePending = false
		a.onError(fmt.Errorf("resume conversation: %s", reason))
		a.resumable = ""
		a.onResumable("")
		switch a.phase.(type) {
		case startTimedOut, timedOut:
			// Ox already asked the process to exit.
		default:
			a.proc.Terminate(a.killAfter)
		}
		a.end(agent.LostConversation("Claude"))
		return
	}
	if a.startupOutput(m) {
		return
	}
	a.noteConversation(m)
	switch m.Type {
	case "control_response":
		if !a.interruptAnswered(m.Response) {
			a.controlResponse(m.Response)
		}
	case "control_request":
		a.controlRequest(m.RequestID, m.Request)
	case "control_cancel_request":
		a.approvals.Cancel(m.RequestID)
	case "command_lifecycle":
		a.commandLifecycle(m)
	case "system":
		a.systemMessage(m)
	case "assistant":
		a.assistantMessage(m)
	case "user":
		a.userMessage(m)
	case "stream_event":
		a.streamEvent(m)
	case "rate_limit_event":
		if windows := m.usageWindows(); len(windows) > 0 {
			a.publish(agent.UsageUpdate(windows))
		}
	case "result":
		a.turnResult(m)
	}
}

// noteConversation records the conversation m belongs to and reports it as
// resumable once model output has begun it.
func (a *Agent) noteConversation(m message) {
	if m.SessionID != "" {
		a.conversationID = m.SessionID
	}
	switch m.Type {
	case "stream_event", "assistant", "user", "result":
		// The command lifecycle and system/init can precede a resumable
		// transcript. Model output follows the saved prompt, and even an
		// empty result completes a local command like /clear.
		if a.conversationID == "" {
			return
		}
		a.resumePending = false
		if a.conversationID != a.resumable {
			a.resumable = a.conversationID
			a.onResumable(a.resumable)
		}
	}
}

func (a *Agent) commandLifecycle(m message) {
	switch m.State {
	case "started":
		a.finishFrame(m.CommandUUID, true)
	case "cancelled":
		a.finishFrame(m.CommandUUID, false)
	}
}

func (a *Agent) systemMessage(m message) {
	switch m.Subtype {
	case "session_state_changed":
		// The agent reports requires_action itself, when it publishes
		// an approval.
		switch m.State {
		case agent.StateRunning, agent.StateIdle:
			a.sessionState(m.State)
		}
	case "background_tasks_changed":
		a.tracker.SetTasks(len(m.Tasks))
	}
}

func (a *Agent) assistantMessage(m message) {
	// A synthetic message, which Claude writes itself, used no context.
	if m.ParentToolUseID == "" && m.Message.Model != "<synthetic>" {
		a.latest.model, a.latest.tokens = m.Message.Model, m.contextTokens()
		a.reportContext()
	}
	for _, use := range m.toolUses() {
		switch use.Name {
		case "CronCreate", "ScheduleWakeup":
			a.mayHaveSchedules = true
		}
		if m.ParentToolUseID == "" {
			a.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: use.ID, ToolName: use.Name, Input: use.Input})
		}
	}
}

func (a *Agent) userMessage(m message) {
	if m.ParentToolUseID != "" {
		return
	}
	for _, r := range m.toolResults() {
		// Omit an interrupted call's error result so the client shows it stopped.
		if r.IsError && len(a.stops) > 0 {
			continue
		}
		a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: r.ToolUseID, Result: &agent.Result{Text: r.Text, IsError: r.IsError}, Images: r.Images})
	}
}

func (a *Agent) streamEvent(m message) {
	delta := m.Event.Delta
	if m.ParentToolUseID != "" || m.Event.Type != "content_block_delta" {
		return
	}
	switch {
	case delta.Type == "text_delta" && delta.Text != "":
		a.streamedText = true
		a.publish(agent.Update{Type: agent.UpdateTextDelta, Text: delta.Text})
	case delta.Type == "thinking_delta" && delta.Thinking != "":
		a.publish(agent.Update{Type: agent.UpdateReasoningDelta, Text: delta.Thinking})
	}
}

func (a *Agent) turnResult(m message) {
	a.exitDiagnostic = ""
	for model, u := range m.ModelUsage {
		if u.ContextWindow > 0 {
			a.windows[model] = u.ContextWindow
		}
	}
	a.reportContext()
	result := agent.Result{Text: m.Result, IsError: m.failed()}
	if strings.HasPrefix(m.TerminalReason, "aborted") {
		// errors[] holds only internal diagnostics for an interrupt.
		result.Text = "Interrupted"
		result.Interrupted = true
	} else if result.IsError {
		result.Text = m.errorText()
	}
	if !result.IsError && !a.streamedText && result.Text != "" {
		a.publish(agent.Update{Type: agent.UpdateTextDelta, Text: result.Text})
	}
	a.streamedText = false
	// Claude follows an automatic turn with an empty bookkeeping result,
	// which has no terminal_reason.
	if result.Text != "" || result.IsError || m.TerminalReason != "" {
		a.publish(agent.Update{Type: agent.UpdateResult, Result: &result})
	}
	// A later turn before idle, such as one reporting a background
	// subagent's findings, is Claude's own.
	if p, ok := a.phase.(*prompting); ok {
		p.turn = ""
	}
}

// reportContext publishes the latest main-thread assistant message's context
// once its model's window is known and the figure has changed.
func (a *Agent) reportContext() {
	window, ok := a.windows[a.latest.model]
	if !ok {
		return
	}
	usage := agent.ContextUsage{Tokens: a.latest.tokens, Window: window}
	if usage != a.context {
		a.context = usage
		a.publish(agent.ContextUpdate(&usage))
	}
}

func (a *Agent) configured(settings agent.Settings) {
	if settings != a.settings {
		a.settings = settings
		a.onConfigured(settings)
	}
}

func (a *Agent) Idle() bool {
	_, available := a.phase.(available)
	return available && a.tracker.Idle()
}

func (a *Agent) Snapshot() agent.Snapshot {
	return agent.Snapshot{State: a.tracker.State(), Approvals: a.approvals.Pending(), Queued: a.tracker.Queued()}
}

// startupOutput handles a diagnostic or initialize response while starting or
// draining a timed-out start. A startup turn's result is published normally.
func (a *Agent) startupOutput(m message) bool {
	switch a.phase.(type) {
	case starting, startTimedOut:
	default:
		return false
	}
	switch {
	case m.Type == "result" && m.failed() && a.tracker.Reported() == agent.StateIdle:
		a.exitDiagnostic = m.errorText()
	case m.Type == "control_response" && m.Response.RequestID == "initialize":
		if _, ok := a.phase.(starting); !ok {
			return true // A late response cannot revive a timed-out start.
		}
		if m.Response.Subtype == "success" {
			a.exitDiagnostic = ""
			a.ready()
		} else {
			a.proc.Terminate(a.killAfter)
			a.end(fmt.Sprintf("Claude refused initialization (%s): %s", m.Response.Subtype, m.Response.Error))
		}
	default:
		return false
	}
	return true
}

func (a *Agent) exit(exit process.Exit) {
	switch p := a.phase.(type) {
	case starting:
		a.end(cmp.Or(a.exitDiagnostic, exit.Stderr, exitReason(exit)))
	case startTimedOut:
		a.end(joinReasons(fmt.Sprintf("no startup response within %v", p.limit), a.exitDiagnostic, exit.Stderr))
	case timedOut:
		// Ox asked the process to exit.
		a.end("")
	default:
		// Claude exits on its own only when something has gone wrong, which
		// can cut short a turn it started itself.
		a.end(joinReasons(exitReason(exit), a.exitDiagnostic, exit.Stderr))
	}
}

func joinReasons(parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(s string) bool { return s == "" }), "\n")
}

func exitReason(exit process.Exit) string {
	if exit.Err != nil {
		return "Claude exited: " + exit.Err.Error()
	}
	return "Claude exited"
}

// Stop asks Claude to exit and ends the agent at once. The process exits,
// or is killed, in the background.
func (a *Agent) Stop() {
	a.proc.Terminate(a.killAfter)
	a.end(a.tracker.StopReason("Claude"))
}

// end ends the agent, for its process's exit, Stop, or a start Ox gave up
// on. It drops every input Claude has not taken, ends a configuration, and
// withdraws approvals. A nonempty reason is published as exited, naming the
// input whose turn was cut short, or else the latest untaken input.
func (a *Agent) end(reason string) {
	turn := ""
	var done func(error)
	var err error
	switch p := a.phase.(type) {
	case *prompting:
		turn = p.turn
	case *configuring:
		done, err = p.done, p.fail(agent.ErrExited)
	case timedOut:
		done, err = p.done, p.err
	case starting, startTimedOut, available, exited:
	}
	final := a.tracker.End(reason, turn)
	// Ending writes nothing, so a configuration ends here rather than
	// through endConfiguration.
	if done != nil {
		done(err)
	}
	a.approvals.Withdraw()
	stopped := a.stopped
	a.stopped = nil
	for _, calls := range stopped {
		calls.end()
	}
	if reason != "" {
		a.publish(final)
	}
	a.phase = exited{}
	a.settleStops()
	close(a.done)
}

func (a *Agent) Exited() bool {
	_, exited := a.phase.(exited)
	return exited
}

// Reaped is closed once Claude has exited. Claude ends its Bash tool
// processes when it exits on SIGTERM.
func (a *Agent) Reaped() <-chan struct{} {
	return a.proc.Reaped()
}
