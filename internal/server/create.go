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
		record.Worktree, record.Directory = worktreePathsForSession(record.ID, worktrees, prefix)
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
	sess.post(func() { _ = sess.deliver(first(sess), "", sess.reportFirstFailure) })
	if sess.firstLine != "" {
		go sess.generateTitle(prompt)
	}
	return nil
}

// reportFirstFailure drops a new session's opening input and records the
// reason as its exit. No request is waiting for the delivery outcome.
func (sess *session) reportFirstFailure(input agent.Input, err error) {
	log.Printf("session %s: first input: %v", sess.id, err)
	dropped := input.Update(agent.UpdatePromptCancelled)
	// A failed delivery leaves no image stored for the drop to name.
	dropped.Images = nil
	dropped.Time = time.Now()
	sess.update(dropped)
	sess.update(agent.Update{Type: agent.UpdateExited, Error: err.Error(), Time: dropped.Time})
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

func worktreePathsForSession(id, worktrees, prefix string) (root, directory string) {
	root = filepath.Join(worktrees, id)
	return root, filepath.Join(root, prefix)
}

// The parent's goroutine owns the child until first handoff succeeds. Only
// placement checks see its worktree while the agent is starting.
func (s *Server) addChild(parent *session, record *store.Session, args childArgs) error {
	owner := s.worktreeOwner(args.placementPath())
	s.mu.Lock()
	err := s.checkChildLocked(parent, record.Child.Name, owner)
	// The parent is a member while its goroutine runs.
	w := s.workspaceOf(parent)
	label := parent.labelLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}

	sess, err := s.storeSession(w, record, "")
	if err != nil {
		return err
	}
	expected := args.physical
	made := false
	wt := args.newWorktree
	if wt != nil {
		s.mu.Lock()
		s.startingWorktrees[sess] = struct{}{}
		s.mu.Unlock()
		err = wt.create(parent.directory, record.Directory, owner)
		made = err == nil
		expected = record.Directory
	}
	if err == nil {
		err = sess.deliver(messageInput(parent, label, sess, args.Message), expected, nil)
	}
	if err == nil {
		s.mu.Lock()
		if !s.closed {
			delete(s.startingWorktrees, sess)
			s.publishLocked(w, sess)
			s.mu.Unlock()
			go sess.run()
			return nil
		}
		s.mu.Unlock()
		err = errShuttingDown
	}
	sess.discard()
	var cleanup error
	if made {
		if removeErr := wt.discard(); removeErr != nil {
			cleanup = fmt.Errorf("discard %s: %w", wt.root, removeErr)
		}
	}
	cleanup = errors.Join(cleanup, s.store.DeleteSession(sess.id))
	s.mu.Lock()
	delete(s.startingWorktrees, sess)
	s.mu.Unlock()
	if cleanup != nil {
		log.Printf("session %s: discard unpublished child: %v", sess.id, cleanup)
		return errors.Join(err, cleanup)
	}
	return err
}

// checkChildLocked reports why parent may not have a child named name now,
// using the given owner's checkout, if any. The caller holds s.mu.
func (s *Server) checkChildLocked(parent *session, name string, owner *session) error {
	if slices.ContainsFunc(s.children(parent), func(other *session) bool { return other.child.Name == name }) {
		return fmt.Errorf("a child named %q already exists", name)
	}
	if err := s.checkStarterLocked(parent); err != nil {
		return err
	}
	depth := -1
	for ancestor := range s.ancestorsLocked(parent) {
		depth++
		if ancestor == owner {
			owner = nil
		}
	}
	if depth >= s.config.MaxChildDepth {
		return fmt.Errorf("child sessions nest at most %d deep", s.config.MaxChildDepth)
	}
	if owner != nil {
		return errors.New("dir is in another session's worktree")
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
		Harness: harnessName, Model: model, Effort: effort, PermissionMode: settings.PermissionMode,
	}, nil
}
