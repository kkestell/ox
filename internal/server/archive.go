package server

import (
	"errors"
	"log"
	"slices"

	"github.com/kkestell/ox/internal/agent"
)

// archive holds the family through its archive and teardown, and returns once
// their processes have exited.
func (sess *session) archive() error {
	family := sess.holdFamily()
	defer family.release()
	if err := sess.markArchived(family); err != nil {
		family.apply(nil)
		return err
	}
	retired := family.apply(func(m *session) []<-chan struct{} { return m.teardown(false) })
	for _, reaped := range retired {
		<-reaped
	}
	return nil
}

// markArchived archives the held family once every member is free. It stores
// and sets the members' flags and tells every client.
func (sess *session) markArchived(family familyHold) error {
	if !family.free() {
		return agent.ErrBusy
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.setArchivedLocked(family.members, true)
}

func (sess *session) isArchived() bool {
	sess.server.mu.Lock()
	defer sess.server.mu.Unlock()
	return sess.archived
}

// unarchive makes the family usable. An ancestor's archive or destroy must
// hold this goroutine before changing its state, so the eligibility checks
// hold through the change. The reply follows the broadcasts under s.mu.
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
