package server

import (
	"context"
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
	paused bool // written by run, read under Server.mu by other goroutines
	// worktreeBranch is the branch a top-level session's worktree was on when
	// an archive last removed its folder, or "". Written by archive on the
	// session's goroutine and read by any family member's start, under
	// Server.mu.
	worktreeBranch string
	// The first nonblank first line of the prompts the user sent a top-level
	// session, shortened, empty before it has one. Written only by run.
	firstLine string
	// The title the titling model wrote for a top-level session or the user
	// gave it, empty before it has one. Guarded by Server.mu.
	title string
	// The state last published to clients. Written by whoever owns the
	// session: its builder until run starts, then run, under Server.mu once
	// the session is published.
	state         string
	turnStartedAt time.Time // zero outside running and requires_action; guarded with state
	// finished is the history position of the latest turn end that marked the
	// session unread, 0 before any, and read is the position through which the
	// user has read it. Written only by run, under the lock, so run reads them
	// without it.
	finished, read int64

	// reports are this session's reports and notices that its
	// recipient has not taken, oldest first. Guarded by Server.mu, beside the
	// session's published state, so its recipient reads both in one critical
	// section.
	reports []agent.Report

	// Owned by run.
	shells        shellSession
	settings      agent.Settings
	resumeToken   string
	history       history
	pausedNotices []agent.Input // machine notices received during a pause, in arrival order
	notify        bool          // the running turn took a user prompt or called notify_user
	taken         inputSources
	audience      audience // retained for harness-initiated turns with no new input

	// The session's agent and where the session is between creation and its
	// end, read and written through the methods in lifecycle.go.
	life life
}

// newSession builds a stored session, whose goroutine its caller starts.
// firstLine is the first nonblank first line of the prompts the user sent it,
// or "".
func (s *Server) newSession(record *store.Session, workspace, firstLine string) *session {
	sess := &session{
		server: s, id: record.ID, harness: record.Harness, workspace: workspace, directory: record.Directory, worktree: record.Worktree, child: record.Child, createdAt: record.CreatedAt,
		ops: make(chan func()), done: make(chan struct{}), archived: record.Archived, pinned: record.Pinned, paused: record.Paused, worktreeBranch: record.WorktreeBranch, firstLine: firstLine, title: record.Title,
		state:       agent.StateParked,
		finished:    record.Finished,
		read:        record.Read,
		settings:    agent.Settings{Model: record.Model, Effort: record.Effort, PermissionMode: record.PermissionMode},
		resumeToken: record.ResumeToken,
		history:     history{store: s.store, sessionID: record.ID},
		life:        life{phase: phaseParked{}},
	}
	sess.ctx, sess.cancel = context.WithCancel(context.Background())
	return sess
}

// sendPrompt refuses a user prompt while any input waits for the agent to
// take it; a message waits its turn instead.
func (sess *session) sendPrompt(input agent.Input) (string, error) {
	if len(sess.snapshot().Queued) != 0 {
		return "", agent.ErrBusy
	}
	if err := sess.deliver(input); err != nil {
		return "", err
	}
	sess.setPaused(false)
	return input.MessageID, nil
}

// deliver starts the session for input, stores input's images and sends it.
// The images are stored before the send, so a client can load them as soon as
// it sees the input, and deleted when the send fails, so a failed delivery
// leaves none stored.
func (sess *session) deliver(input agent.Input) error {
	if err := sess.start(); err != nil {
		return err
	}
	var err error
	if input.Images, err = sess.storeImages(input.Images); err != nil {
		log.Printf("session %s: store images: %v", sess.id, err)
		return err
	}
	if err := sess.send(input); err != nil {
		sess.deleteImages(input.Images)
		return err
	}
	return nil
}

// send passes input to the running agent, or holds it while a model and
// effort choice or configuration waits.
func (sess *session) send(input agent.Input) error {
	r := sess.life.phase.(*phaseRunning)
	if !r.waiting() {
		return r.agent.Send(input)
	}
	r.held = append(r.held, input)
	queued := input.Update(agent.UpdatePromptQueued)
	queued.Time = time.Now()
	sess.update(queued)
	sess.showState(r, input.MessageID)
	return nil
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
		if images[i].ID == "" {
			images[i].ID = newID()
		}
		stored[i] = store.Image{ID: images[i].ID, MimeType: images[i].MimeType, Data: images[i].Data}
	}
	if err := sess.server.store.AddImages(sess.id, stored); err != nil {
		return nil, err
	}
	return images, nil
}

// approve answers a pending approval. A parked session has none.
func (sess *session) approve(requestID string, response agent.ApprovalResponse) error {
	if p := sess.shells.waiting(requestID); p != nil {
		return sess.answerShell(p, response)
	}
	a := sess.agent()
	if a == nil {
		return agent.ErrApprovalNotFound
	}
	return a.Approve(requestID, response)
}

// stopAndSend reserves input on this process before interrupting anything.
// Its acknowledgement belongs to the user; handoff belongs to settle.
func (sess *session) stopAndSend(input agent.Input) (string, error) {
	r, err := sess.workingSession()
	if err != nil {
		return "", err
	}
	if input.Images, err = sess.storeImages(input.Images); err != nil {
		return "", err
	}
	p := &replacement{input: input}
	r.replacement = p
	queued := input.Update(agent.UpdatePromptQueued)
	queued.Time = time.Now()
	sess.update(queued)
	sess.interruptTurn(r, true, func(err error) {
		if r.replacement != p {
			return
		}
		if err != nil {
			sess.dropReplacement(r, false, err)
			sess.showState(r, input.MessageID)
			return
		}
		p.ready = true
	})
	return input.MessageID, nil
}

func (sess *session) resume() error {
	if r, ok := sess.life.phase.(*phaseRunning); ok && r.replacement != nil {
		return agent.ErrBusy
	}
	sess.setPaused(false)
	return nil
}

// interrupt drops any replacement even if the agent already settled.
func (sess *session) interrupt(done func(error)) {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok {
		done(nil)
		return
	}
	replacing := r.replacement != nil
	if replacing {
		id := r.replacement.input.MessageID
		sess.dropReplacement(r, true, nil)
		sess.showState(r, id)
	}
	if !working(sess.state) && len(r.followUps) == 0 {
		done(nil)
		return
	}
	sess.interruptTurn(r, !replacing, done)
}

func (sess *session) interruptTurn(r *phaseRunning, openWindow bool, done func(error)) {
	sess.setPaused(true)
	sess.clearFollowUps(r)
	sess.interruptShells()
	if len(r.held) > 0 {
		last := r.held[len(r.held)-1].MessageID
		sess.dropHeld(r, true)
		sess.showState(r, last)
	}
	if r.stop == nil {
		if !openWindow {
			r.agent.Interrupt(done)
			return
		}
		r.stop = &stopWindow{}
	}
	window := r.stop
	window.requests++
	r.agent.Interrupt(func(err error) {
		window.requests--
		if window.requests == 0 && r.stop == window {
			r.stop = nil
		}
		done(err)
	})
}

// configure applies patch to the user's latest choice of settings. A model
// alone takes the chosen effort when the model offers it, so a client need not
// know the effort. A parked session adopts the settings at once, unless it is
// archived. A running one hands a permission mode to its agent, which applies
// it at once, and keeps a model and effort pending until the agent is idle.
func (sess *session) configure(patch agent.SettingsPatch) error {
	harness := sess.server.config.Harnesses[sess.harness]
	requested := sess.requested()
	if patch.Model != nil && patch.Effort == nil {
		if effort := harness.Effort(*patch.Model, requested.Effort); effort != requested.Effort {
			patch.Effort = &effort
		}
	}
	settings := patch.Apply(requested)
	// Only the model and effort the patch changes are checked, so a stored
	// model the configuration no longer offers can stay.
	if patch.Model != nil || patch.Effort != nil {
		if err := harness.CheckModel(settings.Model, settings.Effort); err != nil {
			return &codedError{jsonrpc.InvalidParams, err.Error()}
		}
	}
	r, running := sess.life.phase.(*phaseRunning)
	if !running {
		if sess.isArchived() {
			return errArchived
		}
		sess.adopt(settings)
		return nil
	}
	if patch.PermissionMode != nil {
		if err := r.agent.SetPermissionMode(*patch.PermissionMode); err != nil {
			return err
		}
	}
	if patch.Model != nil || patch.Effort != nil {
		choice := settings.ModelEffort()
		r.choice = &choice
		sess.normalize()
		sess.announce(nil)
	}
	return nil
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

func (sess *session) setPaused(paused bool) {
	if sess.paused == paused {
		return
	}
	s := sess.server
	s.mu.Lock()
	if err := s.store.SetPaused(sess.id, paused); err != nil {
		log.Printf("session %s: store paused: %v", sess.id, err)
	}
	sess.paused = paused
	method := "session/paused"
	if !paused {
		method = "session/resumed"
	}
	s.broadcast(method, struct {
		SessionID string `json:"session_id"`
	}{sess.id})
	if !paused {
		s.familyChangedLocked(sess)
	}
	s.mu.Unlock()
	if !paused {
		for _, notice := range sess.pausedNotices {
			sess.acceptNotice(notice)
		}
		sess.pausedNotices = nil
	}
}

// acceptMessage sends a message, which queues it behind every input the
// agent has not taken.
func (sess *session) acceptMessage(message agent.Input) error {
	if sess.paused {
		return errPaused
	}
	if err := sess.start(); err != nil {
		return err
	}
	return sess.send(message)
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

// availableDirectory acquires the directory for harness and file operations.
// Neither may use an archived or deleting session's directory.
func (sess *session) availableDirectory() (string, error) {
	if sess.isArchived() {
		return "", errArchived
	}
	if sess.deleting() {
		return "", errDeleting
	}
	return sess.ensureDirectory()
}

// ensureDirectory makes the top-level session's worktree when its folder is
// gone, from its branch, or on a new branch when the branch is gone too.
// Unarchive uses it before making the directory available again.
func (sess *session) ensureDirectory() (string, error) {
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

func fromUser(update agent.Update) bool {
	return update.From == "" && len(update.Reports) == 0 && update.ShellCompletion == nil
}

func (sess *session) endTurn() {
	if sess.taken != (inputSources{}) {
		sess.audience = sess.taken.audience()
		sess.taken = inputSources{}
	}
	sess.endShellTurn()
	sess.notify = false
}

func working(state string) bool {
	return state == agent.StateRunning || state == agent.StateRequiresAction
}

func (sess *session) showLocked(state string, at time.Time) {
	if !working(state) {
		sess.turnStartedAt = time.Time{}
	} else if !working(sess.state) {
		sess.turnStartedAt = at
	}
	sess.state = state
}

// update records an update and, for a member session, broadcasts it under
// Server.mu, where membership is decided. A state or parked update sets the
// published state in the same critical section, so it and workspace/list
// reach every connection in one order, and the session's readiness to take
// the reports sent to it is decided there too.
func (sess *session) update(update agent.Update) {
	switch update.Type {
	case agent.UpdatePrompt:
		sess.beginShellTurn()
		if update.ShellCompletion != nil {
			sess.takeShellNotice(update)
			break
		}
		if fromUser(update) {
			sess.notify = true
			sess.taken.user = true
		} else {
			sess.taken.sessions = true
		}
	case agent.UpdateToolUse:
		sess.beginShellTurn()
	case agent.UpdateResult:
		result := *update.Result
		result.Quiet = !sess.notify && !result.IsError && !result.Interrupted
		if r, ok := sess.life.phase.(*phaseRunning); ok && r.stop != nil {
			result.StopRequested = true
			r.stop = nil
		}
		update.Result = &result
		fallthrough
	case agent.UpdateExited, agent.UpdateParked:
		sess.endTurn()
	case agent.UpdateToolResult:
		images, err := sess.storeImages(update.Images)
		if err != nil {
			log.Printf("session %s: store tool result images: %v", sess.id, err)
		}
		update.Images = images
	}
	marksUnread := (update.Type == agent.UpdateExited || update.Type == agent.UpdateResult && !update.Result.Quiet) &&
		(sess.reportsTo() == "" || sess.audience != audienceParent)
	position := sess.history.record(update, marksUnread)
	notification := struct {
		SessionID string `json:"session_id"`
		agent.Update
		TurnStartedAt time.Time `json:"turn_started_at,omitzero"`
	}{SessionID: sess.id, Update: update}
	s := sess.server
	s.mu.Lock()
	unread := sess.unreadLocked()
	switch update.Type {
	case agent.UpdateState:
		sess.showLocked(update.State, update.Time)
		notification.TurnStartedAt = sess.turnStartedAt
	case agent.UpdateParked:
		sess.showLocked(agent.StateParked, update.Time)
	case agent.UpdatePrompt:
		if working(sess.state) {
			sess.turnStartedAt = update.Time
			notification.TurnStartedAt = sess.turnStartedAt
		}
	case agent.UpdateResult, agent.UpdateExited:
		// A turn that is not recorded has no position, and is not read or
		// unread.
		if position > 0 && marksUnread {
			sess.finished = position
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
		delete(sess.shells.origins, update.MessageID)
		if update.From != "" {
			sess.tellDropped(update)
		}
	case update.Type == agent.UpdatePromptQueued && fromUser(update) && sess.child == nil:
		sess.labelFrom(update.Text)
	}
	sess.report(update, sess.audience)
}

// unreadLocked is the history position of the latest turn the user has not
// read, or 0 when none is unread. The caller holds Server.mu.
func (sess *session) unreadLocked() int64 {
	if sess.finished > sess.read {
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
// has seen, no further than the latest turn end that marked it unread, so a
// later unread turn stays unread.
func (sess *session) markRead(through int64) {
	through = min(through, sess.finished)
	if through <= sess.read {
		return
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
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
// not taken. A parent receives the notice with the child's reports; a
// top-level creator takes it directly.
func (sess *session) tellDropped(update agent.Update) {
	s := sess.server
	s.mu.Lock()
	sender := s.sessions[update.From]
	if sender == nil || s.closed {
		s.mu.Unlock()
		return
	}
	text := droppedText(update)
	if update.From == sess.reportsTo() {
		sess.keepReportLocked(text)
		s.mu.Unlock()
		return
	}
	notice := droppedInput(sess, sess.labelLocked(), text)
	s.mu.Unlock()
	go sender.post(func() { sender.acceptNotice(notice) })
}

func (sess *session) acceptNotice(notice agent.Input) {
	sess.server.mu.Lock()
	closed := sess.server.closed
	sess.server.mu.Unlock()
	if closed {
		return
	}
	if sess.paused {
		sess.pausedNotices = append(sess.pausedNotices, notice)
		return
	}
	if err := sess.acceptMessage(notice); err != nil {
		delete(sess.shells.origins, notice.MessageID)
		log.Printf("session %s: deliver notice %s: %v", sess.id, notice.MessageID, err)
	}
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
	sess.normalize()
	sess.announce(nil)
}

// announce tells every client the settings the session uses, the model and
// effort change pending, if any, and err, the failure of a pending change.
func (sess *session) announce(err error) {
	params := struct {
		SessionID string `json:"session_id"`
		agent.Settings
		Pending *agent.ModelEffort `json:"pending,omitempty"`
		Error   string             `json:"error,omitempty"`
	}{SessionID: sess.id, Settings: sess.settings, Pending: sess.pending()}
	if err != nil {
		params.Error = err.Error()
	}
	sess.server.broadcast("session/configured", params)
}

// markResumable keeps the token even when storing it fails, as adopt keeps
// settings: the harness has already started the conversation. An empty token,
// for a conversation the harness no longer has, is kept the same way, since
// resuming it can only fail again.
func (sess *session) markResumable(token string) {
	sess.resumeToken = token
	if err := sess.save(); err != nil {
		log.Printf("mark session %s resumable: %v", sess.id, err)
	}
}
