package server

import (
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"

	"github.com/kkestell/ox/internal/agent"
)

type archiveResult struct {
	WorktreeWarning string `json:"worktree_warning,omitempty"`
}

// archive holds the family through its preflight checks, archive, teardown,
// and worktree cleanup. Only a failure before the archive is a refusal.
func (sess *session) archive(discardChanges bool) (archiveResult, error) {
	family := sess.holdFamily()
	defer family.release()
	owners := family.ownedWorktrees()
	err := sess.markArchived(family, owners, discardChanges)
	if err != nil {
		family.apply(nil)
		return archiveResult{}, err
	}
	retired := family.apply(func(m *session) []<-chan struct{} { return m.teardown(false) })
	for _, reaped := range retired {
		<-reaped
	}
	var warnings []string
	for _, w := range slices.Backward(owners) {
		if err := w.remove(false, discardChanges); err != nil {
			if coded, ok := errors.AsType[*codedError](err); ok && coded.code == worktreeUnsaved {
				warnings = append(warnings, fmt.Sprintf("Ox kept the checkout at %s: %v. You can unarchive the session to save the work.", w.owner.worktree, err))
			} else {
				warnings = append(warnings, fmt.Sprintf("Worktree cleanup failed at %s: %v. Inspect the folder and stop any process still writing there. If Git no longer recognizes it as the session’s worktree, move the entire folder to safety before unarchiving.", w.owner.worktree, err))
			}
		}
	}
	return archiveResult{strings.Join(warnings, "\n")}, nil
}

// markArchived archives the held family, once every member is free and,
// without discardChanges, no owned checkout holds work its removal would
// lose. It stores and sets the members' flags and tells every client.
func (sess *session) markArchived(family familyHold, owners []ownedWorktree, discardChanges bool) error {
	if !family.free() {
		return agent.ErrBusy
	}
	if !discardChanges {
		if err := sess.checkWorktrees(owners); err != nil {
			return err
		}
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.setArchivedLocked(family.members, true)
}

func (f familyHold) ownedWorktrees() []ownedWorktree {
	s := f.members[0].server
	s.mu.Lock()
	defer s.mu.Unlock()
	var owners []ownedWorktree
	for _, m := range f.members {
		if m.worktree != "" {
			owners = append(owners, s.ownedWorktreeLocked(m))
		}
	}
	return owners
}

func (sess *session) checkWorktrees(owners []ownedWorktree) error {
	for _, w := range owners {
		if err := unsavedRefusal(w.owner.worktree); err != nil {
			return w.removalError(sess, err)
		}
	}
	return nil
}

func (w ownedWorktree) removalError(target *session, err error) error {
	if w.owner == target {
		return err
	}
	return fmt.Errorf("%w (%s)", err, w.owner.worktree)
}

func (sess *session) recordWorktreeBranch(branch string) error {
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	if branch == "" || branch == sess.worktreeBranch {
		return nil
	}
	if err := s.store.SetWorktreeBranch(sess.id, branch); err != nil {
		log.Printf("session %s: store worktree branch: %v", sess.id, err)
		return err
	}
	sess.worktreeBranch = branch
	return nil
}

func (sess *session) isArchived() bool {
	sess.server.mu.Lock()
	defer sess.server.mu.Unlock()
	return sess.archived
}

// unarchive acquires the directory before making the family usable. An
// ancestor's archive or destroy must hold this goroutine before changing
// its state or removing its worktree, so the eligibility checks hold through
// restoration. The reply follows the broadcasts under s.mu.
func (sess *session) unarchive(reply func(error)) {
	if sess.deleting() {
		reply(errDeleting)
		return
	}
	s := sess.server
	s.mu.Lock()
	if sess.child != nil && s.sessions[sess.child.ParentID].archived {
		s.mu.Unlock()
		reply(errors.New("parent session is archived"))
		return
	}
	s.mu.Unlock()
	family := sess.holdFamily()
	defer family.release()
	defer family.apply(nil)
	if slices.ContainsFunc(family.members[1:], (*session).deleting) {
		reply(errDeleting)
		return
	}
	if _, err := sess.ensureDirectory(); err != nil {
		reply(err)
		return
	}
	for _, m := range family.members[1:] {
		if m.worktree != "" {
			if _, err := m.ensureDirectory(); err != nil {
				reply(err)
				return
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	reply(s.setArchivedLocked(family.members, false))
}

// setArchivedLocked stores and sets the members' archived flags and tells
// every client. The caller holds s.mu.
func (s *Server) setArchivedLocked(members []*session, archived bool) error {
	if s.closed {
		return errShuttingDown
	}
	ids := make([]string, len(members))
	for i, m := range members {
		ids[i] = m.id
	}
	if err := s.store.SetArchived(ids, archived); err != nil {
		log.Printf("session %s: store archived: %v", members[0].id, err)
		return err
	}
	method := "session/unarchived"
	if archived {
		method = "session/archived"
	}
	for _, m := range members {
		m.archived = archived
		s.broadcast(method, struct {
			SessionID string `json:"session_id"`
		}{m.id})
	}
	for _, m := range members {
		s.familyChangedLocked(m)
	}
	return nil
}
