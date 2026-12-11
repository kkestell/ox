package server

import (
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/store"
)

// created is the answer to a top-level session's creation.
type created struct {
	SessionID string `json:"session_id"`
	Directory string `json:"directory"`
	Worktree  string `json:"worktree,omitempty"`
}

// createTopLevel creates the top-level session record describes in the
// workspace, with a worktree when worktree is set. Without s.mu it checks that
// the workspace can have a worktree, which changes nothing. Then, in one
// critical section under s.mu, it admits the creation, assigns the session's
// ID and directory, stores it, has answer queue the request's answer, publishes
// the session, starts its goroutine, and posts the session's first operation,
// which starts it, making its worktree, and hands it first's input, and starts
// titling it. prompt is the user's prompt that labels and titles the session,
// or "".
func (s *Server) createTopLevel(workspaceID string, record *store.Session, worktree bool, prompt string, answer func(created), first func(*session) agent.Input) error {
	var prefix, worktrees string
	if worktree {
		s.mu.Lock()
		w := s.workspace(workspaceID)
		s.mu.Unlock()
		if w == nil {
			return errWorkspaceNotFound
		}
		// A workspace's path never changes.
		var err error
		if prefix, worktrees, err = repository(w.path, s.worktrees); err != nil {
			return err
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	w, err := s.admitSessionLocked(workspaceID, record)
	if err != nil {
		return err
	}
	record.ID = newID()
	record.Directory = w.path
	if worktree {
		record.Worktree = filepath.Join(worktrees, record.ID)
		record.Directory = filepath.Join(record.Worktree, prefix)
	}
	sess, err := s.storeSession(w, record, firstLine(prompt))
	if err != nil {
		return err
	}
	answer(created{record.ID, record.Directory, record.Worktree})
	s.publishLocked(w, sess)
	go sess.run()
	// Posted under s.mu, so the first operation runs before the end Close
	// posts.
	sess.post(func() { sess.deliverFirst(first(sess)) })
	if sess.firstLine != "" {
		go sess.generateTitle(prompt)
	}
	return nil
}

// deliverFirst hands a new session its first input, starting it. No request
// waits on the input, so one the session cannot take is recorded as dropped,
// with the reason as the session's exit, and the session stays parked.
func (sess *session) deliverFirst(input agent.Input) {
	err := sess.deliver(input)
	if err == nil {
		return
	}
	log.Printf("session %s: first input: %v", sess.id, err)
	dropped := input.Update(agent.UpdatePromptCancelled)
	// A failed delivery leaves no image stored for the drop to name.
	dropped.Images = nil
	dropped.Time = time.Now()
	sess.update(dropped)
	sess.update(agent.Update{Type: agent.UpdateExited, Error: err.Error(), Time: dropped.Time})
	sess.stop()
}

// admitSessionLocked checks a top-level session's creation and returns its
// workspace. The caller holds s.mu.
func (s *Server) admitSessionLocked(workspaceID string, record *store.Session) (*workspace, error) {
	// Close ends the goroutine of every session that exists when it starts.
	if s.closed {
		return nil, errShuttingDown
	}
	harness, offered := s.config.Harnesses[record.Harness]
	if !offered {
		return nil, &codedError{jsonrpc.InvalidParams, fmt.Sprintf("harness %q is not configured", record.Harness)}
	}
	if err := harness.CheckModel(record.Model, record.Effort); err != nil {
		return nil, &codedError{jsonrpc.InvalidParams, err.Error()}
	}
	w := s.workspace(workspaceID)
	if w == nil {
		return nil, errWorkspaceNotFound
	}
	return w, nil
}

// storeSession stores the session record describes in w and builds it,
// unpublished, labeled with firstLine, or "". Its creation time is set here,
// just before it is published or launched, so the list and the store order
// sessions alike.
func (s *Server) storeSession(w *workspace, record *store.Session, firstLine string) (*session, error) {
	record.CreatedAt = time.Now()
	if err := s.store.AddSession(w.id, record); err != nil {
		log.Printf("session %s: store session: %v", record.ID, err)
		return nil, err
	}
	return s.newSession(record, w.path, firstLine), nil
}

// publishLocked adds sess to w and to the sessions requests reach, and tells
// every client. The caller holds s.mu and still owns sess, whose goroutine
// has not started.
func (s *Server) publishLocked(w *workspace, sess *session) {
	sess.showLocked(sess.snapshot().State, time.Now())
	w.sessions = append(w.sessions, sess)
	s.sessions[sess.id] = sess
	s.broadcast("session/created", struct {
		WorkspaceID string `json:"workspace_id"`
		sessionInfo
	}{w.id, sess.infoLocked()})
}

// addChild checks that parent may have the child record names now, in the
// directory whose physical form is physical, or "" for parent's own, then adds
// it with text as its first message, on parent's goroutine. The checks hold
// until publication: only parent's goroutine creates its children or archives
// it, and its depth is fixed. Only shutdown can intervene, so it is decided at
// publication. The child is launched off s.mu and published only once its
// agent holds the first message. A launch or first Send that fails leaves no
// child.
func (s *Server) addChild(parent *session, record *store.Session, physical, text string) error {
	s.mu.Lock()
	err := s.checkChildLocked(parent, record.Child.Name, physical)
	// The parent is a member while its goroutine runs.
	w := s.workspaceOf(parent)
	label := parent.labelLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}

	sess, err := s.launch(w, record, func(sess *session) error {
		return sess.acceptMessage(messageInput(parent, label, sess, text))
	})
	if err != nil {
		return err
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		s.discardUnpublished(sess)
		return errShuttingDown
	}
	s.publishLocked(w, sess)
	s.mu.Unlock()
	go sess.run()
	return nil
}

// launch stores the session record describes in w and has first hand it its
// first input, which starts its agent, without s.mu. The session is not
// published, so the caller owns it until it publishes it or discards it with
// discardUnpublished. A failure leaves no agent or stored row.
func (s *Server) launch(w *workspace, record *store.Session, first func(*session) error) (*session, error) {
	sess, err := s.storeSession(w, record, "")
	if err != nil {
		return nil, err
	}
	if err := first(sess); err != nil {
		s.discardUnpublished(sess)
		return nil, err
	}
	return sess, nil
}

// discardUnpublished ends a session that was never published, whose agent
// stops and whose processes exit first, so its directory can be removed, then
// deletes its stored row.
func (s *Server) discardUnpublished(sess *session) {
	sess.discard()
	if err := s.store.DeleteSession(sess.id); err != nil {
		log.Printf("session %s: delete unpublished session: %v", sess.id, err)
	}
}

// checkChildLocked reports why parent may not have a child named name now, in
// the directory whose physical form is physical, or "" for parent's own. Only
// the family of a worktree's owner works in it. The caller holds s.mu.
func (s *Server) checkChildLocked(parent *session, name, physical string) error {
	if slices.ContainsFunc(s.children(parent), func(other *session) bool { return other.child.Name == name }) {
		return fmt.Errorf("a child named %q already exists", name)
	}
	if err := s.checkStarterLocked(parent); err != nil {
		return err
	}
	top, depth := s.topLocked(parent)
	if depth >= s.config.MaxChildDepth {
		return fmt.Errorf("child sessions nest at most %d deep", s.config.MaxChildDepth)
	}
	if physical != "" {
		if owner := s.worktreeOwnerLocked(physical); owner != nil && owner != top {
			return errors.New("dir is in another session's worktree")
		}
	}
	return nil
}

// checkStarterLocked reports why caller may not start a session now. The
// caller holds s.mu.
func (s *Server) checkStarterLocked(caller *session) error {
	if caller.archived {
		return errArchived
	}
	if caller.deleting() {
		return errDeleting
	}
	return nil
}

// checkTitle returns the title a session is started with or renamed to,
// trimmed, or why it is refused.
func checkTitle(title string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" || utf8.RuneCountInString(title) > titleRunes || strings.ContainsAny(title, "\r\n") {
		return "", fmt.Errorf("title must be one line of 1 to %d characters", titleRunes)
	}
	return title, nil
}

// checkWorkspaceName returns the trimmed name, including empty to clear it.
func checkWorkspaceName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > titleRunes || strings.ContainsAny(name, "\r\n") {
		return "", fmt.Errorf("name must be one line of at most %d characters", titleRunes)
	}
	return name, nil
}

// startedRecord resolves the harness and settings of a session the caller
// starts, on the caller's goroutine, and checks them against the
// configuration. The session always takes the caller's permission mode. An
// empty harness is the caller's; an empty model is the caller's, on the
// caller's harness only; an empty effort is the caller's when the model
// offers it, else the model's first. The caller's settings are the ones its
// user last chose.
func (s *Server) startedRecord(caller *session, harnessName, model, effort string) (*store.Session, error) {
	if harnessName == "" {
		harnessName = caller.harness
	}
	harness, offered := s.config.Harnesses[harnessName]
	if !offered {
		return nil, fmt.Errorf("harness %q is not configured", harnessName)
	}
	settings := caller.requested()
	if model == "" {
		if harnessName != caller.harness {
			return nil, errors.New("model is required with another harness")
		}
		model = settings.Model
	}
	if effort == "" {
		effort = harness.Effort(model, settings.Effort)
	}
	if err := harness.CheckModel(model, effort); err != nil {
		return nil, err
	}
	return &store.Session{
		ID: newID(), Harness: harnessName, Model: model, Effort: effort, PermissionMode: settings.PermissionMode,
	}, nil
}
