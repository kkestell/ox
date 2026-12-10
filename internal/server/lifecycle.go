package server

import (
	"errors"
	"log"
	"slices"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

// life is a session's agent, where the session is between creation and its
// end, and the processes of the agents it has dropped. A session is built
// parked, and after that only this file reads or writes it.
type life struct {
	// phase is written only by the session's owner, its builder until run
	// starts, then run, and only under Server.mu, through enterLocked, so the
	// owner reads it without the lock. Any other goroutine holds Server.mu and
	// reads only which phase it is, never the agent or timer inside.
	phase phase
	// retired holds the Reaped channels of dropped agents whose processes may
	// still be running. Read and written only by the session's owner.
	retired []<-chan struct{}
}

// phase is where a session is between creation and its end. Each phase's
// fields exist only while the session is in it.
//
//sumtype:decl
type phase interface{ isPhase() }

// phaseParked holds a session that has no agent.
type phaseParked struct{}

// phaseRunning holds a session that has an agent.
type phaseRunning struct {
	runID     string
	stop      *stopWindow
	agent     agent.Agent
	parkTimer *time.Timer // armed while the agent is parkable
	// choice is the latest model and effort the user chose, kept until the
	// agent applies it or refuses it, or nil.
	choice *agent.ModelEffort
	// inflight is the model and effort handed to the agent's Configure, until
	// it calls done, or nil.
	inflight *agent.ModelEffort
	// held is the input sent while a choice or a configuration waits, oldest
	// first, which the agent gets once neither does, so it runs on the new
	// settings.
	held        []agent.Input
	followUps   []agent.Input // editable user tasks not yet handed to the agent
	replacement *replacement
}

type replacement struct {
	input agent.Input
	ready bool // this process acknowledged the interrupt
}

// A Stop targets at most one result, even if the harness publishes another
// turn before acknowledging the interrupt. Concurrent Stops may share it.
type stopWindow struct{ requests int }

// waiting reports that a model and effort choice or configuration waits.
func (r *phaseRunning) waiting() bool {
	return r.choice != nil || r.inflight != nil
}

// shown is the state the session publishes for the agent's state: running
// while the session holds input, as for input the agent has not taken.
func (sess *session) shown(r *phaseRunning, state string) string {
	if sess.shells.asks() {
		return agent.StateRequiresAction
	}
	if (len(r.held) > 0 || r.replacement != nil) && (state == agent.StateIdle || state == agent.StateBackground) {
		return agent.StateRunning
	}
	return state
}

// phaseDeleting holds a session while its family is being deleted.
type phaseDeleting struct{}

// phaseEnded holds a session whose goroutine has returned or is about to.
type phaseEnded struct{}

func (phaseParked) isPhase()   {}
func (*phaseRunning) isPhase() {}
func (phaseDeleting) isPhase() {}
func (phaseEnded) isPhase()    {}

// enterLocked moves the session into phase p. readyLocked reads whether a
// session is being deleted, so the end of a delete has the session and the
// session it reports to deliver the reports that waited on it. The caller
// holds Server.mu.
func (sess *session) enterLocked(p phase) {
	s := sess.server
	wasDeleting := sess.deleting()
	sess.life.phase = p
	if wasDeleting {
		s.familyChangedLocked(s.reportsToLocked(sess))
		s.familyChangedLocked(sess)
	}
}

// enter moves the session into phase p.
func (sess *session) enter(p phase) {
	sess.server.mu.Lock()
	defer sess.server.mu.Unlock()
	sess.enterLocked(p)
}

// agent is the session's running agent, or nil.
func (sess *session) agent() agent.Agent {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		return r.agent
	}
	return nil
}

// deleting reports whether the session is being deleted. The session's owner
// calls it freely; any other caller holds Server.mu.
func (sess *session) deleting() bool {
	_, ok := sess.life.phase.(phaseDeleting)
	return ok
}

// free reports whether the session is parked, or its agent is idle and it
// holds no input. A session being deleted is not free, since its delete holds
// its processes' Reaped channels until they exit.
func (sess *session) free() bool {
	switch p := sess.life.phase.(type) {
	case phaseParked:
		return true
	case *phaseRunning:
		return p.agent.Idle() && p.replacement == nil && len(p.held) == 0 && len(p.followUps) == 0
	default:
		return false
	}
}

// retiredProcesses is a copy of the Reaped channels of the session's dropped
// agents whose processes may still be running.
func (sess *session) retiredProcesses() []<-chan struct{} {
	return slices.Clone(sess.life.retired)
}

func (sess *session) run() {
	defer close(sess.done)
	defer sess.cancel()
	for {
		var running *phaseRunning
		var events <-chan agent.Event
		var park <-chan time.Time
		switch p := sess.life.phase.(type) {
		case phaseEnded:
			return
		case *phaseRunning:
			running, events = p, p.agent.Events()
			if p.parkTimer != nil {
				park = p.parkTimer.C
			}
		case phaseParked, phaseDeleting:
		}
		select {
		case op := <-sess.ops:
			op()
		case event := <-events:
			running.agent.Handle(event)
		case <-park:
			sess.stop()
		}
		sess.settle()
		sess.armPark()
	}
}

// settle hands the user's model and effort choice to the agent once it is
// idle and no configuration is in flight, and passes the agent the held input
// once neither waits. It is the only caller of the agent's Configure.
func (sess *session) settle() {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok {
		return
	}
	// Some adapters finish Stop callbacks during teardown, before Exited is set.
	if r.agent.Exited() {
		sess.park(r)
		return
	}
	if r.choice != nil && r.inflight == nil && r.agent.Idle() {
		sess.configureAgent(r)
	}
	if !r.waiting() {
		if p := r.replacement; p != nil && p.ready {
			if err := r.agent.Send(p.input); err != nil {
				sess.dropReplacement(r, false, err)
			} else {
				r.replacement = nil
				sess.setPaused(false)
			}
			sess.showState(r, p.input.MessageID)
		}
		sess.release(r)
		if len(r.followUps) > 0 && r.agent.Idle() {
			sess.handOff(r)
		}
	}
}

// release passes the held input to the agent in order. A failed send means
// the process is exiting, so the rest is dropped.
func (sess *session) release(r *phaseRunning) {
	for len(r.held) > 0 {
		if err := r.agent.Send(r.held[0]); err != nil {
			log.Printf("session %s: send held input: %v", sess.id, err)
			sess.dropHeld(r, false)
			return
		}
		r.held = r.held[1:]
	}
}

// dropHeld drops the held input with prompt_cancelled, marked Interrupted for
// an interrupt.
func (sess *session) dropHeld(r *phaseRunning, interrupted bool) {
	held := r.held
	r.held = nil
	for _, input := range held {
		dropped := input.Update(agent.UpdatePromptCancelled)
		dropped.Interrupted = interrupted
		dropped.Time = time.Now()
		sess.update(dropped)
	}
}

func (sess *session) dropReplacement(r *phaseRunning, interrupted bool, err error) {
	if p := r.replacement; p != nil {
		r.replacement = nil
		u := p.input.Update(agent.UpdatePromptCancelled)
		u.Interrupted = interrupted
		if err != nil {
			u.Error = err.Error()
		}
		u.Time = time.Now()
		sess.update(u)
	}
}

// showState publishes the session's state when it changes, naming messageID.
func (sess *session) showState(r *phaseRunning, messageID string) {
	if state := sess.shown(r, r.agent.Snapshot().State); state != sess.state {
		sess.update(agent.Update{MessageID: messageID, Type: agent.UpdateState, State: state, Time: time.Now()})
	}
}

// fromAgent publishes an update of the session's agent. The session announced
// held input when it took it, and is running while it holds input.
func (sess *session) fromAgent(update agent.Update) {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		switch update.Type {
		case agent.UpdatePromptQueued:
			if (r.replacement != nil && r.replacement.input.MessageID == update.MessageID) || slices.ContainsFunc(r.held, func(in agent.Input) bool { return in.MessageID == update.MessageID }) {
				return
			}
		case agent.UpdateState:
			// Input-backed turns start on prompt, not the running state
			// that merely names an accepted input. Native turns have no input ID.
			if working(update.State) && update.MessageID == "" {
				sess.beginShellTurn()
			}
			if update.State = sess.shown(r, update.State); update.State == sess.state {
				return
			}
		}
	}
	sess.update(update)
}

// configureAgent hands the user's choice to the agent. A refusal drops the
// choice only if the user has not chosen again since; a newer choice is
// handed over next.
func (sess *session) configureAgent(r *phaseRunning) {
	change := *r.choice
	r.inflight = &change
	r.agent.Configure(change, func(err error) {
		r.inflight = nil
		if errors.Is(err, agent.ErrExited) {
			// The agent's park folds the choice into the stored settings.
			return
		}
		if err != nil {
			// The session keeps the settings the harness reports.
			log.Printf("session %s: configure: %v", sess.id, err)
			if *r.choice == change {
				r.choice = nil
			}
		}
		sess.normalize()
		if err != nil {
			sess.announce(err)
		}
	})
}

// normalize drops a choice equal to the applied model and effort while no
// configuration is in flight; while one is, the choice may still have to undo
// it.
func (sess *session) normalize() {
	if r, ok := sess.life.phase.(*phaseRunning); ok && r.inflight == nil && r.choice != nil && *r.choice == sess.settings.ModelEffort() {
		r.choice = nil
	}
}

// pending is the user's model and effort choice while it differs from the
// applied one, or nil.
func (sess *session) pending() *agent.ModelEffort {
	if r, ok := sess.life.phase.(*phaseRunning); ok && r.choice != nil && *r.choice != sess.settings.ModelEffort() {
		return r.choice
	}
	return nil
}

// requested is the user's latest choice of settings: the applied settings
// with the pending model and effort laid over them.
func (sess *session) requested() agent.Settings {
	if pending := sess.pending(); pending != nil {
		return sess.settings.With(*pending)
	}
	return sess.settings
}

// snapshot is the agent's snapshot with the held input queued behind its
// own, or a parked one with no approvals or inputs while the session is
// parked.
func (sess *session) snapshot() agent.Snapshot {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok {
		return agent.Snapshot{State: agent.StateParked, Approvals: []agent.Approval{}, Queued: []agent.Input{}}
	}
	snapshot := r.agent.Snapshot()
	snapshot.State = sess.shown(r, snapshot.State)
	for _, p := range sess.shells.pending {
		if p.asking {
			snapshot.Approvals = append(snapshot.Approvals, p.approval)
		}
	}
	snapshot.Queued = append(snapshot.Queued, r.held...)
	if r.replacement != nil {
		snapshot.Queued = append(snapshot.Queued, r.replacement.input)
	}
	return snapshot
}

// armPark starts the park timer when the agent becomes parkable and stops it
// when the agent stops being parkable, so the full period restarts each time.
func (sess *session) armPark() {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok {
		return
	}
	parkable := sess.server.parkAfter > 0 && r.replacement == nil && len(r.followUps) == 0 && len(sess.shells.pending) == 0 && r.agent.Parkable()
	switch {
	case !parkable && r.parkTimer != nil:
		r.parkTimer.Stop()
		r.parkTimer = nil
	case parkable && r.parkTimer == nil:
		r.parkTimer = time.NewTimer(sess.server.parkAfter)
	}
}

var (
	errPaused   = errors.New("the user stopped this session; only the user can resume it, by sending it a prompt or resuming it in Ox")
	errArchived = errors.New("session is archived")
	errDeleting = errors.New("session is being deleted")
)

// start starts a parked session for an input, unless it is archived or being
// deleted. The sender receives the error of a harness that cannot be
// launched; a start that fails later ends the agent, which drops its inputs
// and reports why.
func (sess *session) start() error {
	if sess.agent() != nil {
		return nil
	}
	directory, err := sess.availableDirectory()
	if err != nil {
		return err
	}
	runID := newID()
	a, err := sess.server.harnesses[sess.harness].Start(agent.Options{
		SessionID: sess.id,
		Workspace: directory,
		Resume:    sess.resumeToken,
		Called:    sess.history.called,

		Settings: sess.settings,
		MCP: agent.MCPServer{
			Name:         mcpServerName,
			Command:      sess.server.mcp.Forwarder,
			Env:          map[string]string{"OX_SOCKET": sess.server.mcp.Socket, "OX_SESSION_ID": sess.id, "OX_RUN_ID": runID},
			Instructions: sessionInstructions,
			Approved:     approvedTools(),
		},
		OnUpdate:     sess.fromAgent,
		OnIdle:       sess.endTurn,
		OnResumable:  sess.markResumable,
		OnConfigured: sess.adopt,
		OnError:      func(err error) { log.Printf("session %s: %v", sess.id, err) },
	})
	if err != nil {
		return err
	}
	sess.enter(&phaseRunning{agent: a, runID: runID})
	return nil
}

// stop ends the agent at once; its process exits in the background.
func (sess *session) stop() {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		r.agent.Stop()
		sess.park(r)
	}
}

// park parks the session, whose agent has ended. The user's choice goes into
// the stored settings, which the next process starts with, and the held input
// is dropped.
func (sess *session) park(r *phaseRunning) {
	if r.parkTimer != nil {
		r.parkTimer.Stop()
	}
	sess.enter(phaseParked{})
	sess.settleEnded(r)
	sess.retire(r.agent)
}

// settleEnded stores the user's choice of an agent that has ended, which the
// next process starts with, and drops the held input.
func (sess *session) settleEnded(r *phaseRunning) {
	if r.choice != nil {
		sess.adopt(sess.settings.With(*r.choice))
	}
	sess.dropHeld(r, false)
	sess.dropReplacement(r, false, agent.ErrExited)
	sess.clearFollowUps(r)
}

// retire drops the agent that has ended, keeping what tells when its
// processes have exited, and tells every client.
func (sess *session) retire(a agent.Agent) {
	sess.life.retired = slices.DeleteFunc(sess.life.retired, func(reaped <-chan struct{}) bool {
		select {
		case <-reaped:
			return true
		default:
			return false
		}
	})
	sess.life.retired = append(sess.life.retired, a.Reaped())
	sess.update(agent.Update{Type: agent.UpdateParked, Time: time.Now()})
}

// destroy holds the family through preflight so no child can join between
// the check and its parent's entry into deleting. Only a top-level session
// owns a worktree; all its descendants may be using it.
func (sess *session) destroy(reply func(error)) {
	if sess.deleting() {
		reply(errDeleting)
		return
	}
	family := sess.holdFamily()
	defer family.release()
	sess.server.mu.Lock()
	overlap := slices.ContainsFunc(family.members[1:], (*session).deleting)
	sess.server.mu.Unlock()
	if overlap {
		family.apply(nil)
		reply(errDeleting)
		return
	}
	if sess.worktree != "" {
		if err := unsavedRefusal(sess.worktree); err != nil {
			family.apply(nil)
			reply(err)
			return
		}
	}
	retired := family.apply((*session).beginDelete)
	go func() {
		for _, reaped := range retired {
			<-reaped
		}
		var err error
		if sess.worktree != "" {
			err = deleteWorktree(sess.id, sess.workspace, sess.worktree)
		}
		// A worktree refusal parks everyone without deleting a row. On
		// success, remove children before their parent, on each owner.
		finished := make(chan error)
		for _, child := range slices.Backward(family.members[1:]) {
			if child.post(func() { finished <- child.finishDelete(err) }) {
				err = <-finished
			} else {
				err = errShuttingDown
			}
		}
		if !sess.post(func() { reply(sess.finishDelete(err)) }) {
			reply(errShuttingDown)
		}
	}()
}

// beginDelete enters deleting before stopping, so the stop sends no report
// and delivers none to this session.
func (sess *session) beginDelete() {
	running, _ := sess.life.phase.(*phaseRunning)
	if running != nil && running.parkTimer != nil {
		running.parkTimer.Stop()
	}
	sess.enter(phaseDeleting{})
	sess.closeShells()
	// The process stops first, so it records nothing after the events are gone.
	if running != nil {
		running.agent.Stop()
		sess.settleEnded(running)
		sess.retire(running.agent)
	}
}

// finishDelete ends the delete in progress: it deletes the session and
// removes it from every client, dropping its untaken reports, or, when that
// fails, leaves the session parked and listed, with its reports and the
// reports to it delivered as if no delete had been tried.
func (sess *session) finishDelete(err error) error {
	if err == nil {
		if err = sess.server.store.DeleteSession(sess.id); err != nil {
			log.Printf("session %s: delete: %v", sess.id, err)
		}
	}
	s := sess.server
	if err != nil {
		sess.enter(phaseParked{})
		return err
	}
	s.mu.Lock()
	delete(s.sessions, sess.id)
	for _, w := range s.workspaces {
		w.sessions = slices.DeleteFunc(w.sessions, func(other *session) bool { return other == sess })
	}
	s.broadcast("session/destroyed", struct {
		SessionID string `json:"session_id"`
	}{sess.id})
	sess.enterLocked(phaseEnded{})
	s.mu.Unlock()
	return nil
}

// end stops the agent and ends the session's goroutine.
func (sess *session) end() {
	sess.closeShells()
	for _, reaped := range sess.life.retired {
		<-reaped
	}
	sess.stop()
	sess.enter(phaseEnded{})
}

// discard ends a session whose goroutine never started: it stops the agent
// and waits for its processes to exit, then ends the session as run would end
// it, so work it started, such as titling, stops, and a post to it reports
// false.
func (sess *session) discard() {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		r.agent.Stop()
		<-r.agent.Reaped()
	}
	sess.enter(phaseEnded{})
	sess.cancel()
	close(sess.done)
}
