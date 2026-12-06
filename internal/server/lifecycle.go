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
	agent     agent.Agent
	parkTimer *time.Timer // armed while the agent is parkable
}

// phaseDeleting holds a session from the start of its delete until the delete
// ends. reply answers the delete.
type phaseDeleting struct{ reply func(error) }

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

// free reports whether the session is parked or its agent is idle.
func (sess *session) free() bool {
	a := sess.agent()
	return a == nil || a.Idle()
}

// retiredProcesses is a copy of the Reaped channels of the session's dropped
// agents whose processes may still be running.
func (sess *session) retiredProcesses() []<-chan struct{} {
	return slices.Clone(sess.life.retired)
}

// takeRetired takes the Reaped channels of the session's dropped agents whose
// processes may still be running, and leaves none.
func (sess *session) takeRetired() []<-chan struct{} {
	retired := sess.life.retired
	sess.life.retired = nil
	return retired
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
			if running.agent.Exited() {
				sess.park(running)
			}
		case <-park:
			sess.stop()
		}
		sess.armPark()
	}
}

// snapshot is the agent's snapshot, or a parked one with no approvals or
// inputs while the session is parked.
func (sess *session) snapshot() agent.Snapshot {
	a := sess.agent()
	if a == nil {
		return agent.Snapshot{State: agent.StateParked, Approvals: []agent.Approval{}, Queued: []agent.Input{}}
	}
	return a.Snapshot()
}

// armPark starts the park timer when the agent becomes parkable and stops it
// when the agent stops being parkable, so the full period restarts each time.
func (sess *session) armPark() {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok {
		return
	}
	parkable := sess.server.parkAfter > 0 && r.agent.Parkable()
	switch {
	case !parkable && r.parkTimer != nil:
		r.parkTimer.Stop()
		r.parkTimer = nil
	case parkable && r.parkTimer == nil:
		r.parkTimer = time.NewTimer(sess.server.parkAfter)
	}
}

var (
	errArchived = errors.New("session is archived")
	errDeleting = errors.New("session is being deleted")
)

// start returns the session's running agent, starting a parked session for
// an input, unless it is archived or being deleted. The sender receives the
// error of a harness that cannot be launched; a start that fails later ends
// the agent, which drops its inputs and reports why.
func (sess *session) start() (agent.Agent, error) {
	if a := sess.agent(); a != nil {
		return a, nil
	}
	if sess.isArchived() {
		return nil, errArchived
	}
	if sess.deleting() {
		return nil, errDeleting
	}
	directory, err := sess.runDirectory()
	if err != nil {
		return nil, err
	}
	cronCreated, err := sess.server.store.CronCreated(sess.id)
	if err != nil {
		log.Printf("session %s: read history: %v", sess.id, err)
	}
	a, err := sess.server.harnesses[sess.harness].Start(agent.Options{
		SessionID:   sess.id,
		Workspace:   directory,
		Resume:      sess.resumeToken,
		CronCreated: cronCreated,
		Recent:      sess.history.recent,
		Settings:    sess.settings,
		MCP: agent.MCPServer{
			Name:         mcpServerName,
			Command:      sess.server.mcp.Forwarder,
			Env:          map[string]string{"OX_SOCKET": sess.server.mcp.Socket, "OX_SESSION_ID": sess.id},
			Instructions: sessionInstructions,
			Approved:     approvedTools(),
		},
		OnUpdate:     sess.update,
		OnResumable:  sess.markResumable,
		OnConfigured: sess.adopt,
		OnError:      func(err error) { log.Printf("session %s: %v", sess.id, err) },
	})
	if err != nil {
		return nil, err
	}
	sess.enter(&phaseRunning{agent: a})
	return a, nil
}

// stop ends the agent at once; its process exits in the background.
func (sess *session) stop() {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		r.agent.Stop()
		sess.park(r)
	}
}

// park parks the session, whose agent has ended.
func (sess *session) park(r *phaseRunning) {
	if r.parkTimer != nil {
		r.parkTimer.Stop()
	}
	sess.enter(phaseParked{})
	sess.retire(r.agent)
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

// destroy puts the session into deleting and stops the agent, then waits off
// the goroutine for every process the session started to exit and removes
// its worktree, so the goroutine keeps answering meanwhile. finishDelete
// takes the outcome back on the goroutine and replies. destroy refuses while
// the session has children; a child is created only on its parent's
// goroutine, which refuses while deleting, so none appears before the delete
// finishes. It refuses a worktree holding work its removal would lose before
// it stops anything; work written after that check is refused by the
// removal, with the agent stopped. Nothing starts the agent while it waits,
// since only the goroutine starts it and it refuses while deleting. While
// deleting, the session makes no report, its untaken reports wait, and
// reports to it wait.
func (sess *session) destroy(reply func(error)) {
	if sess.deleting() {
		reply(errDeleting)
		return
	}
	s := sess.server
	s.mu.Lock()
	hasChildren := len(s.children(sess)) > 0
	s.mu.Unlock()
	if hasChildren {
		reply(errors.New("session has child sessions"))
		return
	}
	if sess.worktree != "" {
		if err := unsavedRefusal(sess.worktree); err != nil {
			reply(err)
			return
		}
	}
	// The session is deleting before it stops, so its stop makes no report
	// and delivers none to it.
	running, _ := sess.life.phase.(*phaseRunning)
	if running != nil && running.parkTimer != nil {
		running.parkTimer.Stop()
	}
	sess.enter(phaseDeleting{reply})
	// The process stops first, so it records nothing after the events are gone.
	if running != nil {
		running.agent.Stop()
		sess.retire(running.agent)
	}
	retired := sess.takeRetired()
	id, workspace, worktree := sess.id, sess.workspace, sess.worktree
	go func() {
		for _, reaped := range retired {
			<-reaped
		}
		var err error
		if worktree != "" {
			err = deleteWorktree(id, workspace, worktree)
		}
		if !sess.post(func() { sess.finishDelete(err) }) {
			reply(errShuttingDown)
		}
	}()
}

// finishDelete ends the delete in progress: it deletes the session and
// removes it from every client, dropping its untaken reports, or, when that
// fails, leaves the session parked and listed, with its reports and the
// reports to it delivered as if no delete had been tried. Either way it
// replies.
func (sess *session) finishDelete(err error) {
	reply := sess.life.phase.(phaseDeleting).reply
	if err == nil {
		if err = sess.server.store.DeleteSession(sess.id); err != nil {
			log.Printf("session %s: delete: %v", sess.id, err)
		}
	}
	s := sess.server
	if err != nil {
		sess.enter(phaseParked{})
		reply(err)
		return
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
	reply(nil)
}

// end stops the agent and ends the session's goroutine.
func (sess *session) end() {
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
