package server

import (
	"errors"
	"fmt"
	"log"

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
	err := sess.markArchived(family, discardChanges)
	if err != nil {
		family.apply(nil)
		return archiveResult{}, err
	}
	retired := family.apply(func(m *session) []<-chan struct{} { return m.teardown(false) })
	for _, reaped := range retired {
		<-reaped
	}
	if sess.worktree != "" {
		if err := sess.removeArchivedWorktree(discardChanges); err != nil {
			if coded, ok := errors.AsType[*codedError](err); ok && coded.code == worktreeUnsaved {
				return archiveResult{fmt.Sprintf("Ox kept the checkout at %s: %v. You can unarchive the session to save the work.", sess.worktree, err)}, nil
			}
			return archiveResult{fmt.Sprintf("Worktree cleanup failed at %s: %v. Inspect the folder and stop any process still writing there. If Git no longer recognizes it as the session’s worktree, move the entire folder to safety before unarchiving.", sess.worktree, err)}, nil
		}
	}
	return archiveResult{}, nil
}

// markArchived archives the held family, once every member is free and,
// without discardChanges, sess's worktree holds no work its removal would
// lose. It stores and sets the members' flags and tells every client.
func (sess *session) markArchived(family familyHold, discardChanges bool) error {
	if !family.free() {
		return agent.ErrBusy
	}
	// Only a top-level session has a worktree. A failed check, such as for a
	// repository that was moved, comes back from the removal, after the
	// family is archived.
	if sess.worktree != "" && !discardChanges {
		if err := unsavedRefusal(sess.worktree); err != nil {
			return err
		}
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.setArchivedLocked(family.members, true)
}

// removeArchivedWorktree records the worktree's branch before removing it.
// The family's processes have already exited.
func (sess *session) removeArchivedWorktree(discardChanges bool) error {
	present, err := probeWorktree(sess.workspace, sess.worktree, false)
	if err != nil {
		return err
	}
	if present {
		if err := sess.recordWorktreeBranch(); err != nil {
			return err
		}
	}
	return removeWorktree(sess.id, sess.workspace, sess.worktree, discardChanges)
}

// recordWorktreeBranch stores the branch the session's worktree is on, so a
// start after its folder is removed makes it again from that branch, even
// one renamed since its creation. A worktree on no branch, or one git cannot
// read, keeps the branch stored before.
func (sess *session) recordWorktreeBranch() error {
	branch := worktreeHead(sess.worktree)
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

// familyLocked is sess followed by every session beneath it, breadth-first.
// The caller holds s.mu.
func (s *Server) familyLocked(sess *session) []*session {
	members := []*session{sess}
	for i := 0; i < len(members); i++ {
		members = append(members, s.children(members[i])...)
	}
	return members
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
	if _, err := sess.ensureDirectory(); err != nil {
		reply(err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	reply(s.setArchivedLocked(s.familyLocked(sess), false))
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
