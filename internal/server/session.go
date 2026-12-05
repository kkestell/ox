package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"slices"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/store"
)

// session is a stored session. Its goroutine, run, owns its state and makes
// every call to its agent; other goroutines reach it only through post. Each
// operation queues its own response there, at once or from the agent event
// that finishes it, so a response lands in a connection's queue after every
// update it reflects and before every update it does not. Until run starts,
// the session belongs to whoever builds it.
type session struct {
	// Fixed at creation.
	server    *Server
	id        string
	harness   string
	workspace string       // the workspace's path
	directory string       // where the harness runs
	worktree  string       // the root of the session's worktree, or ""
	child     *store.Child // nil for a top-level session
	createdAt time.Time
	ops       chan func()
	done      chan struct{} // closed once run returns
	// ctx bounds the work the session starts off its goroutine. run cancels
	// it before it closes done, so nothing it bounds starts after the
	// session has ended.
	ctx    context.Context
	cancel context.CancelFunc

	// Guarded by Server.mu. An archived session has no agent, and the child
	// of an archived session is archived.
	archived bool
	// pinned is set for a top-level session the user pinned, and never for a
	// child. Guarded by Server.mu.
	pinned bool
	// worktreeBranch is the branch a top-level session's worktree was on when
	// an archive last removed its folder, or "". Written by archive on the
	// session's goroutine and read by any family member's start, under
	// Server.mu.
	worktreeBranch string
	// The first nonblank first line of the prompts the user sent a top-level
	// session, shortened, empty before it has one. Written only by run.
	firstLine string
	// The title the titling model wrote for a top-level session, empty
	// before it has one. Written only by run.
	title string
	// The state last published to clients. Written by whoever owns the
	// session: its builder until run starts, then run, under Server.mu once
	// the session is published.
	state string
	// finished is the history position of the session's latest result or
	// exit, 0 before any, and read is the position through which the user has
	// read it, never above finished. Written only by run, under the lock, so
	// run reads them without it.
	finished, read int64
	// deleting answers the delete in progress, nil when none is. Written
	// only by run, under the lock, so run reads it without the lock.
	deleting func(error)

	// reports are the reports of this session's turns and exit that its
	// recipient has not taken, oldest first. Guarded by Server.mu, beside the
	// session's published state, so its recipient reads both in one critical
	// section.
	reports []agent.Report

	// Owned by run.
	settings    agent.Settings
	resumeToken string
	history     history
	agent       agent.Agent // nil while parked
	parkTimer   *time.Timer // armed while the agent is parkable
	ended       bool
	// exiting holds the Reaped channels of dropped agents whose processes
	// may still be running, so a delete waits for them.
	exiting []<-chan struct{}
}

// newSession builds a stored session, whose goroutine its caller starts.
// firstLine is the first nonblank first line of the prompts the user sent it,
// or "".
func (s *Server) newSession(record *store.Session, workspace, firstLine string) *session {
	sess := &session{
		server: s, id: record.ID, harness: record.Harness, workspace: workspace, directory: record.Directory, worktree: record.Worktree, child: record.Child, createdAt: record.CreatedAt,
		ops: make(chan func()), done: make(chan struct{}), archived: record.Archived, pinned: record.Pinned, worktreeBranch: record.WorktreeBranch, firstLine: firstLine, title: record.Title,
		state:       agent.StateParked,
		finished:    record.Finished,
		read:        record.Read,
		settings:    agent.Settings{Model: record.Model, Effort: record.Effort, PermissionMode: record.PermissionMode},
		resumeToken: record.ResumeToken,
		history:     history{store: s.store, sessionID: record.ID},
	}
	sess.ctx, sess.cancel = context.WithCancel(context.Background())
	return sess
}

func (sess *session) run() {
	defer close(sess.done)
	defer sess.cancel()
	for !sess.ended {
		var events <-chan agent.Event
		if sess.agent != nil {
			events = sess.agent.Events()
		}
		var park <-chan time.Time
		if sess.parkTimer != nil {
			park = sess.parkTimer.C
		}
		select {
		case op := <-sess.ops:
			op()
		case event := <-events:
			sess.agent.Handle(event)
			if sess.agent.Exited() {
				sess.parked()
			}
		case <-park:
			sess.parkTimer = nil
			sess.stop()
		}
		sess.armPark()
	}
}

// snapshot is the agent's snapshot, or a parked one with no approvals or
// inputs while the session is parked.
func (sess *session) snapshot() agent.Snapshot {
	if sess.agent == nil {
		return agent.Snapshot{State: agent.StateParked, Approvals: []agent.Approval{}, Queued: []agent.Input{}}
	}
	return sess.agent.Snapshot()
}

// sendPrompt refuses a user prompt while any input waits for the agent to
// take it; a message waits its turn instead. It stores the prompt's images
// before sending, so a client can load them as soon as it sees the prompt, and
// deletes them when the send fails.
func (sess *session) sendPrompt(prompt userPrompt) (string, error) {
	if len(sess.snapshot().Queued) != 0 {
		return "", agent.ErrBusy
	}
	if err := sess.startForInput(); err != nil {
		return "", err
	}
	images, err := sess.storeImages(prompt.images)
	if err != nil {
		log.Printf("session %s: store images: %v", sess.id, err)
		return "", err
	}
	input := agent.Input{MessageID: newID(), Text: prompt.text, Images: images, Content: prompt.text}
	if err := sess.agent.Send(input); err != nil {
		sess.deleteImages(input.Images)
		return "", err
	}
	return input.MessageID, nil
}

// storeImages gives each image an ID and stores them with the session, so
// session/image serves them before any update names them.
func (sess *session) storeImages(images []agent.Image) ([]agent.Image, error) {
	if len(images) == 0 {
		return images, nil
	}
	images = slices.Clone(images)
	stored := make([]store.Image, len(images))
	for i := range images {
		images[i].ID = newID()
		stored[i] = store.Image{ID: images[i].ID, MimeType: images[i].MimeType, Data: images[i].Data}
	}
	if err := sess.server.store.AddImages(sess.id, stored); err != nil {
		return nil, err
	}
	return images, nil
}

// approve answers a pending approval. A parked session has none.
func (sess *session) approve(requestID string, response json.RawMessage) error {
	if sess.agent == nil {
		return agent.ErrApprovalNotFound
	}
	return sess.agent.Approve(requestID, response)
}

// interrupt stops the agent's turn. A parked session has none to stop.
func (sess *session) interrupt(done func(error)) {
	if sess.agent == nil {
		done(nil)
		return
	}
	sess.agent.Interrupt(done)
}

// configure applies patch to the session's settings. A model alone takes the
// session's current effort when the model offers it, so a client need not know
// the effort. A parked session adopts the settings at once, unless it is
// archived; a running one hands the patch to its agent.
func (sess *session) configure(patch agent.SettingsPatch, done func(error)) {
	harness := sess.server.config.Harnesses[sess.harness]
	if patch.Model != nil && patch.Effort == nil {
		if effort := harness.Effort(*patch.Model, sess.settings.Effort); effort != sess.settings.Effort {
			patch.Effort = &effort
		}
	}
	settings := patch.Apply(sess.settings)
	// Only the model and effort the patch changes are checked, so a stored
	// model the configuration no longer offers can stay.
	if patch.Model != nil || patch.Effort != nil {
		if err := harness.CheckModel(settings.Model, settings.Effort); err != nil {
			done(&codedError{jsonrpc.InvalidParams, err.Error()})
			return
		}
	}
	if sess.agent == nil {
		if sess.isArchived() {
			done(errArchived)
			return
		}
		sess.adopt(settings)
		done(nil)
		return
	}
	sess.agent.Configure(patch, func(err error) {
		if errors.Is(err, agent.ErrExited) {
			// Retain any changes the harness made in the meantime.
			sess.adopt(patch.Apply(sess.settings))
			err = nil
		}
		done(err)
	})
}

// deleteImages deletes the images of a prompt that was dropped or never sent.
func (sess *session) deleteImages(images []agent.Image) {
	if len(images) == 0 {
		return
	}
	ids := make([]string, len(images))
	for i, image := range images {
		ids[i] = image.ID
	}
	if err := sess.server.store.DeleteImages(ids); err != nil {
		log.Printf("session %s: delete images: %v", sess.id, err)
	}
}

// acceptMessage hands a message to the agent, which queues it behind every
// input it has not taken.
func (sess *session) acceptMessage(message agent.Input) error {
	if err := sess.startForInput(); err != nil {
		return err
	}
	message.MessageID = newID()
	return sess.agent.Send(message)
}

// post runs op on the session's goroutine. It reports false once the session
// has ended.
func (sess *session) post(op func()) bool {
	select {
	case sess.ops <- op:
		return true
	case <-sess.done:
		return false
	}
}

// armPark starts the park timer when the agent becomes parkable and stops it
// when the agent stops being parkable, so the full period restarts each time.
func (sess *session) armPark() {
	parkable := sess.agent != nil && sess.server.parkAfter > 0 && sess.agent.Parkable()
	switch {
	case !parkable && sess.parkTimer != nil:
		sess.parkTimer.Stop()
		sess.parkTimer = nil
	case parkable && sess.parkTimer == nil:
		sess.parkTimer = time.NewTimer(sess.server.parkAfter)
	}
}

var (
	errArchived = errors.New("session is archived")
	errDeleting = errors.New("session is being deleted")
)

// startForInput starts a parked session for an input, unless it is archived.
// The sender receives the error of a harness that cannot be launched; a start
// that fails later ends the agent, which drops its inputs and reports why.
func (sess *session) startForInput() error {
	if sess.agent != nil {
		return nil
	}
	if sess.isArchived() {
		return errArchived
	}
	return sess.start()
}

func (sess *session) start() error {
	if sess.deleting != nil {
		return errDeleting
	}
	directory, err := sess.runDirectory()
	if err != nil {
		return err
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
			Command:  sess.server.mcp.Forwarder,
			Env:      map[string]string{"OX_SOCKET": sess.server.mcp.Socket, "OX_SESSION_ID": sess.id},
			Approved: approvedTools(),
		},
		OnUpdate:     sess.update,
		OnResumable:  sess.markResumable,
		OnConfigured: sess.adopt,
		OnError:      func(err error) { log.Printf("session %s: %v", sess.id, err) },
	})
	if err != nil {
		return err
	}
	sess.agent = a
	return nil
}

// runDirectory is where the harness runs: the session's directory, which
// must exist. A session in its top-level session's worktree has the worktree
// made first when its folder is gone, from its branch, or on a new branch
// when the branch is gone too. A new worktree session's first start takes
// that last case.
func (sess *session) runDirectory() (string, error) {
	s := sess.server
	s.mu.Lock()
	top, _ := s.topLocked(sess)
	root, branch, directory := top.worktree, top.worktreeBranch, top.directory
	s.mu.Unlock()
	if root != "" && within(sess.directory, root) {
		if err := ensureWorktree(sess.id, sess.workspace, root, directory, branch); err != nil {
			return "", err
		}
	}
	if info, err := os.Stat(sess.directory); err != nil || !info.IsDir() {
		return "", fmt.Errorf("session directory %s no longer exists", sess.directory)
	}
	return sess.directory, nil
}

// stop ends the agent at once; its process exits in the background.
func (sess *session) stop() {
	if sess.agent != nil {
		sess.agent.Stop()
		sess.parked()
	}
}

// parked drops the agent that has ended, keeping what tells when its
// processes have exited, and tells every client.
func (sess *session) parked() {
	sess.exiting = slices.DeleteFunc(sess.exiting, func(reaped <-chan struct{}) bool {
		select {
		case <-reaped:
			return true
		default:
			return false
		}
	})
	sess.exiting = append(sess.exiting, sess.agent.Reaped())
	sess.agent = nil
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
	if sess.deleting != nil {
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
	s.mu.Lock()
	// The session is deleting before it stops, so its stop makes no report
	// and delivers none to it.
	sess.deleting = reply
	s.mu.Unlock()
	// The process stops first, so it records nothing after the events are gone.
	sess.stop()
	exiting := sess.exiting
	sess.exiting = nil
	id, workspace, worktree := sess.id, sess.workspace, sess.worktree
	go func() {
		for _, reaped := range exiting {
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
	reply := sess.deleting
	if err == nil {
		if err = sess.server.store.DeleteSession(sess.id); err != nil {
			log.Printf("session %s: delete: %v", sess.id, err)
		}
	}
	s := sess.server
	if err != nil {
		s.mu.Lock()
		sess.deleting = nil
		s.familyChangedLocked(s.reportsToLocked(sess))
		s.familyChangedLocked(sess)
		s.mu.Unlock()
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
	s.mu.Unlock()
	sess.ended = true
	reply(nil)
}

func (sess *session) end() {
	sess.stop()
	sess.ended = true
}

// update records an update and, for a member session, tells every client.
// Every update is broadcast under Server.mu, where membership is decided, and
// a state or parked update as it sets the published state, so it and
// workspace/list reach every connection in one order, and the session's
// readiness for the reports sent to it is decided in the same critical section.
func (sess *session) update(update agent.Update) {
	if update.Type == agent.UpdateToolResult {
		images, err := sess.storeImages(update.Images)
		if err != nil {
			log.Printf("session %s: store tool result images: %v", sess.id, err)
		}
		update.Images = images
	}
	position := sess.history.record(update)
	notification := struct {
		SessionID string `json:"session_id"`
		agent.Update
	}{sess.id, update}
	s := sess.server
	s.mu.Lock()
	unread := sess.unreadLocked()
	switch update.Type {
	case agent.UpdateState:
		sess.state = update.State
	case agent.UpdateParked:
		sess.state = agent.StateParked
	case agent.UpdateResult, agent.UpdateExited:
		// A turn that is not recorded has no position, and is not read or
		// unread.
		if position > 0 {
			sess.finished = position
			// A session that reports to another session has its turns read
			// as they end, so one that later reports to no one starts with
			// every earlier turn read.
			if s.reportsToLocked(sess) != nil {
				if err := s.store.SetRead(sess.id, position); err != nil {
					log.Printf("session %s: store read position: %v", sess.id, err)
				}
				sess.read = position
			}
		}
	}
	// A child session is held outside membership until its agent has
	// accepted the first input; publication then reports its state.
	if s.sessions[sess.id] == sess {
		s.broadcast("session/update", notification)
		if update.Type == agent.UpdateState || update.Type == agent.UpdateParked {
			s.familyChangedLocked(sess)
		}
		sess.unreadChangedLocked(unread)
	}
	s.mu.Unlock()
	switch {
	case update.Type == agent.UpdatePromptCancelled:
		sess.deleteImages(update.Images)
		if update.From != "" {
			sess.tellDropped(update)
		}
	case update.Type == agent.UpdatePromptQueued && update.From == "" && update.Reports == nil && sess.child == nil:
		sess.labelFrom(update.Text)
	}
	sess.report(update)
}

// unreadLocked is the history position of the latest turn the user has not
// read, or 0 when the user has read every turn or the session reports to
// another session, which handles its turns. The caller holds Server.mu.
func (sess *session) unreadLocked() int64 {
	if sess.finished > sess.read && sess.server.reportsToLocked(sess) == nil {
		return sess.finished
	}
	return 0
}

// unreadChangedLocked tells every client when the session's unread position
// is no longer before: session/unread with the new position, or session/read
// when nothing is unread. The caller holds Server.mu, and has changed finished
// or read in the same critical section it read before in.
func (sess *session) unreadChangedLocked(before int64) {
	after := sess.unreadLocked()
	if after == before {
		return
	}
	if after == 0 {
		sess.server.broadcast("session/read", struct {
			SessionID string `json:"session_id"`
		}{sess.id})
		return
	}
	sess.server.broadcast("session/unread", struct {
		SessionID string `json:"session_id"`
		Unread    int64  `json:"unread"`
	}{sess.id, after})
}

// markRead moves the read position forward through the position the user
// has seen, no further than the latest finished turn, so a turn that ended
// since stays unread. A session that reports to another session has none to
// read.
func (sess *session) markRead(through int64) {
	through = min(through, sess.finished)
	if through <= sess.read {
		return
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reportsToLocked(sess) != nil {
		return
	}
	before := sess.unreadLocked()
	// The position advances even when storing it fails, as adopt keeps
	// settings.
	if err := s.store.SetRead(sess.id, through); err != nil {
		log.Printf("session %s: store read position: %v", sess.id, err)
	}
	sess.read = through
	if s.sessions[sess.id] == sess {
		sess.unreadChangedLocked(before)
	}
}

// tellDropped sends the sender of a dropped message a notice that it was
// dropped, by an interrupt or by the agent ending. The sender takes it on its
// own goroutine, posted from a new one so this session never waits on the
// sender. A sender that has been deleted gets nothing, and nobody does while
// oxd shuts down.
func (sess *session) tellDropped(update agent.Update) {
	s := sess.server
	s.mu.Lock()
	sender := s.sessions[update.From]
	label := sess.labelLocked()
	closed := s.closed
	s.mu.Unlock()
	if sender == nil || closed {
		return
	}
	notice := droppedInput(sess, label, update.Text, update.Interrupted)
	go sender.post(func() {
		if err := sender.acceptMessage(notice); err != nil {
			log.Printf("session %s: tell %s of a dropped message: %v", sess.id, sender.id, err)
		}
	})
}

// save stores the session's settings and resume token.
func (sess *session) save() error {
	return sess.server.store.SaveSession(&store.Session{
		ID: sess.id, Model: sess.settings.Model, Effort: sess.settings.Effort, PermissionMode: sess.settings.PermissionMode,
		ResumeToken: sess.resumeToken,
	})
}

// adopt keeps settings in use even when storing them fails.
func (sess *session) adopt(settings agent.Settings) {
	if settings == sess.settings {
		return
	}
	sess.settings = settings
	if err := sess.save(); err != nil {
		log.Printf("session %s: store settings: %v", sess.id, err)
	}
	sess.server.broadcast("session/configured", struct {
		SessionID string `json:"session_id"`
		agent.Settings
	}{sess.id, settings})
}

// markResumable keeps the token even when storing it fails, as adopt keeps
// settings: Claude has already started the conversation. An empty token,
// for a conversation the harness no longer has, is kept the same way, since
// resuming it can only fail again.
func (sess *session) markResumable(token string) {
	sess.resumeToken = token
	if err := sess.save(); err != nil {
		log.Printf("mark session %s resumable: %v", sess.id, err)
	}
}
