package ur

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/process"
	"github.com/kkestell/ox/internal/ur/wire"
)

// Agent drives one ur process. ur decides when an input is taken or dropped
// and reports its state; the agent keeps the inputs ur has not reported, the
// pending approvals, and the interrupts waiting on ur, and is the one place
// that tags and times ur's updates. The session goroutine makes every call.
type Agent struct {
	proc   *process.Process
	stdin  *json.Encoder
	events chan agent.Event
	done   chan struct{} // closed when the agent ends, so ur's later output is discarded

	tracker      *agent.Tracker // inputs written and not yet reported taken or dropped
	approvals    *agent.Approvals
	turn         string         // the ID of the latest input ur took into its running turn
	stops        []func(error)  // interrupts written and not yet carried out, oldest first
	settings     agent.Settings // the settings ur has acknowledged
	configures   []configure    // configure commands written and not yet acknowledged, oldest first
	exited       bool
	onUpdate     func(agent.Update)
	onResumable  func(string)
	onConfigured func(agent.Settings)
}

// configure is a configure command's settings, and the Configure waiting on
// it, or nil for a permission mode change.
type configure struct {
	settings agent.Settings
	done     func(error)
}

// startAgent launches ur in the session's workspace.
func startAgent(command, endpoint, decisions, dir string, providers map[string][]string, key func() (string, error), options agent.Options) (agent.Agent, error) {
	// ur runs in the session's workspace, so a relative dir is made oxd's.
	dir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	args := append([]string{"-dir=" + dir, "-permission-mode=" + string(options.Settings.PermissionMode)},
		requestFlags(endpoint, providers, options.Settings.Model, options.Settings.Effort)...)
	if decisions != "" {
		args = append(args, "-decisions="+decisions)
	}
	if options.Resume != "" {
		args = append(args, "-resume="+options.Resume)
	}
	if options.MCP.Command != "" {
		mcp, _ := json.Marshal(options.MCP) // strings always marshal
		args = append(args, "-mcp="+string(mcp), "-session-id="+options.SessionID)
	}
	keyFile, err := keyPipe(key)
	if err != nil {
		return nil, err
	}
	defer keyFile.Close()
	cmd := exec.Command(command, args...)
	cmd.Dir = options.Workspace
	cmd.ExtraFiles = []*os.File{keyFile}
	a := &Agent{
		events: make(chan agent.Event), done: make(chan struct{}), settings: options.Settings,
		onUpdate: options.OnUpdate, onResumable: options.OnResumable, onConfigured: options.OnConfigured,
	}
	// On SIGTERM ur kills its commands' process groups before it exits.
	proc, stdin, err := process.Start(cmd, "ur", options.SessionID, syscall.SIGTERM, parse, a.events, a.done)
	if err != nil {
		return nil, err
	}
	a.proc, a.stdin = proc, json.NewEncoder(stdin)
	a.tracker = agent.NewTracker(a.publish)
	// ur judges its own calls, so its approvals hold no judgments.
	a.approvals = agent.NewApprovals(a.tracker, a.events, a.done)
	return a, nil
}

// protocolError is a line of ur's stdout that is not an event.
type protocolError string

// parse reads one line of ur's stdout.
func parse(line []byte) agent.Event {
	var e wire.Event
	if err := json.Unmarshal(line, &e); err != nil {
		return protocolError(fmt.Sprintf("%v: %q", err, line))
	}
	return e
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

func (a *Agent) Handle(event agent.Event) {
	switch e := event.(type) {
	case wire.Event:
		if err := a.handle(e); err != nil {
			a.broke(err.Error())
		}
	case protocolError:
		a.broke(string(e))
	case process.Exit:
		reason := "Ur exited"
		if e.Err != nil {
			reason += ": " + e.Err.Error()
		}
		if e.Stderr != "" {
			reason += "\n" + e.Stderr
		}
		a.end(reason)
	}
}

// handle takes one of ur's events, or reports how it breaks the protocol.
func (a *Agent) handle(e wire.Event) error {
	switch e.Type {
	case wire.EventTaken:
		if err := a.first(e); err != nil {
			return err
		}
		// The prompt update and the state change Take publishes name it.
		a.turn = e.MessageID
		a.tracker.Take()
	case wire.EventDropped:
		if err := a.first(e); err != nil {
			return err
		}
		a.tracker.DropFirst()
	case wire.EventState:
		switch e.State {
		case agent.StateRunning, agent.StateRequiresAction, agent.StateIdle:
		default:
			return fmt.Errorf("state %q", e.State)
		}
		a.tracker.Report(e.State, "")
		if e.State == agent.StateIdle {
			a.turn = ""
		}
	case wire.EventUpdate:
		if e.Update == nil {
			return errors.New("update event without an update")
		}
		return a.update(*e.Update, e.Images)
	case wire.EventResumable:
		a.onResumable(e.Token)
		if e.Token == "" {
			a.proc.Terminate(agent.KillAfter)
			a.end(agent.LostConversation("Ur"))
		}
	case wire.EventConfigured:
		return a.configured()
	case wire.EventInterrupted:
		if len(a.stops) == 0 {
			return errors.New("interrupted without an interrupt")
		}
		stop := a.stops[0]
		a.stops = a.stops[1:]
		stop(nil)
	default:
		return fmt.Errorf("event type %q", e.Type)
	}
	return nil
}

// first checks that a taken or dropped event names the oldest input ur has
// not reported.
func (a *Agent) first(e wire.Event) error {
	if first, ok := a.tracker.First(); !ok || first.MessageID != e.MessageID {
		return fmt.Errorf("%s %q is not the oldest untaken input", e.Type, e.MessageID)
	}
	return nil
}

// update publishes one of ur's transcript updates, keeping the approvals it
// asks for, with a tool_result's images, which ur sends beside it. A
// cancellation of an approval already answered is not published.
func (a *Agent) update(u agent.Update, images []wire.Image) error {
	if len(images) > 0 && u.Type != agent.UpdateToolResult {
		return fmt.Errorf("images on a %q update", u.Type)
	}
	u.Images = nil
	for _, image := range images {
		if !agent.IsImageType(image.MimeType) {
			return errors.New("a tool_result image that is not a PNG, JPEG, GIF, or WebP image")
		}
		u.Images = append(u.Images, agent.Image{MimeType: image.MimeType, Data: image.Data})
	}
	switch u.Type {
	case agent.UpdateTextDelta, agent.UpdateReasoningDelta, agent.UpdateToolUse, agent.UpdateToolResult, agent.UpdateResult:
		a.publish(u)
	case agent.UpdateApproval:
		a.approvals.Ask(agent.Approval{RequestID: u.RequestID, ToolName: u.ToolName, Request: u.Request})
	case agent.UpdateApprovalCancelled:
		a.approvals.Cancel(u.RequestID)
	default:
		return fmt.Errorf("update type %q", u.Type)
	}
	return nil
}

// broke stops ur, which has broken the protocol.
func (a *Agent) broke(detail string) {
	a.proc.Terminate(agent.KillAfter)
	a.end("Ur broke its protocol: " + detail)
}

func (a *Agent) Snapshot() agent.Snapshot {
	return agent.Snapshot{State: a.tracker.State(), Approvals: a.approvals.Pending(), Queued: a.tracker.Queued()}
}

// Send writes the input to ur at once. Ur takes it into its running turn before
// the turn's next request, or starts a turn with it.
func (a *Agent) Send(input agent.Input) error {
	if a.exited {
		return agent.ErrExited
	}
	in := &wire.Input{MessageID: input.MessageID, Content: input.Content}
	for _, image := range input.Images {
		in.Images = append(in.Images, wire.Image{MimeType: image.MimeType, Data: image.Data})
	}
	if err := a.stdin.Encode(wire.Command{Type: wire.CommandInput, Input: in}); err != nil {
		return fmt.Errorf("send input to Ur: %w", err)
	}
	a.tracker.Accept(input)
	return nil
}

// Approve answers a pending call's approval. Allow runs the call as the model
// wrote it; deny tells the model the user's message.
func (a *Agent) Approve(requestID string, response agent.ApprovalResponse) error {
	command := wire.Command{Type: wire.CommandApprove, RequestID: requestID}
	switch r := response.(type) {
	case agent.Allow:
		command.Behavior = "allow"
	case agent.Deny:
		command.Behavior, command.Message = "deny", r.Message
	default:
		return fmt.Errorf("approval response %T", response)
	}
	return a.approvals.Answer(requestID, func() error {
		return a.stdin.Encode(command)
	})
}

// Interrupt asks ur to drop its untaken inputs and end its turn, and calls
// done once ur has, after the stopped turn's updates.
func (a *Agent) Interrupt(done func(error)) {
	if a.exited || a.tracker.Idle() {
		done(nil)
		return
	}
	if err := a.stdin.Encode(wire.Command{Type: wire.CommandInterrupt}); err != nil {
		done(err)
		return
	}
	a.stops = append(a.stops, done)
}

// Idle is the tracker's, while ur has acknowledged every configure command:
// ur has reported idle and holds no input, and ur starts a turn only with an
// input.
func (a *Agent) Idle() bool {
	return a.tracker.Idle() && len(a.configures) == 0
}

// SetPermissionMode sends ur the settings with mode, which ur uses from its
// next tool call, and reports them once ur acknowledges them.
func (a *Agent) SetPermissionMode(mode agent.PermissionMode) error {
	settings := a.latest()
	if settings.PermissionMode == mode {
		return nil
	}
	settings.PermissionMode = mode
	return a.configure(settings, nil)
}

// Configure sends ur the settings with the model and effort, which it uses
// from the next request, and calls done once ur acknowledges them.
func (a *Agent) Configure(change agent.ModelEffort, done func(error)) {
	if err := a.configure(a.latest().With(change), done); err != nil {
		done(err)
	}
}

// latest is the settings of the last configure command written, or else the
// settings ur uses.
func (a *Agent) latest() agent.Settings {
	if n := len(a.configures); n > 0 {
		return a.configures[n-1].settings
	}
	return a.settings
}

// configure writes settings to ur, which acknowledges them once in use.
func (a *Agent) configure(settings agent.Settings, done func(error)) error {
	if a.exited {
		return agent.ErrExited
	}
	if err := a.stdin.Encode(wire.Command{Type: wire.CommandConfigure, Settings: &settings}); err != nil {
		return fmt.Errorf("configure Ur: %w", err)
	}
	a.configures = append(a.configures, configure{settings, done})
	return nil
}

// configured takes ur's acknowledgement of the oldest configure command
// written, as ur carries out its commands in order.
func (a *Agent) configured() error {
	if len(a.configures) == 0 {
		return errors.New("configured without a configure command")
	}
	c := a.configures[0]
	a.configures = a.configures[1:]
	if c.settings != a.settings {
		a.settings = c.settings
		a.onConfigured(c.settings)
	}
	if c.done != nil {
		c.done(nil)
	}
	return nil
}

// Parkable is true while idle: the conversation file holds the whole
// conversation, and no command outlives its turn.
func (a *Agent) Parkable() bool {
	return a.Idle()
}

// Stop asks ur to exit, which ends its turn and kills its commands, and ends
// the agent at once. ur exits, or is killed, in the background.
func (a *Agent) Stop() {
	a.proc.Terminate(agent.KillAfter)
	reason := ""
	if !a.tracker.Idle() {
		reason = "stopped"
	}
	a.end(reason)
}

// end ends the agent, for Stop, ur's exit, a lost conversation, or a broken
// protocol. It drops every input ur has not taken and withdraws approvals. A
// nonempty reason is published as exited, naming the running turn's input, or
// else the latest untaken input.
func (a *Agent) end(reason string) {
	final := a.tracker.End(reason, a.turn)
	a.approvals.Withdraw()
	if reason != "" {
		a.publish(final)
	}
	for _, stop := range a.stops {
		stop(nil)
	}
	a.stops = nil
	// An unacknowledged permission mode is kept for the next process; the
	// session keeps an unacknowledged model and effort itself.
	if mode := a.latest().PermissionMode; mode != a.settings.PermissionMode {
		a.settings.PermissionMode = mode
		a.onConfigured(a.settings)
	}
	for _, c := range a.configures {
		if c.done != nil {
			c.done(agent.ErrExited)
		}
	}
	a.configures = nil
	a.turn = ""
	a.exited = true
	close(a.done)
}

func (a *Agent) Exited() bool {
	return a.exited
}

// Reaped is closed once ur has exited.
func (a *Agent) Reaped() <-chan struct{} {
	return a.proc.Reaped()
}
