package server

import "slices"

// held is a session whose goroutine waits in hold until the family resumes.
type held struct {
	// free is whether the session was free when held.
	free    bool
	release chan<- func(*session)
	// retired receives, once the session has handled its release, including
	// any stop, the Reaped channels of its agents whose processes may still be
	// running.
	retired <-chan []<-chan struct{}
}

// hold holds the session's goroutine until resume closes. The session runs
// the supplied operation, if any, and reports its retired processes while
// still held. hold reports false once the session has ended.
func (sess *session) hold(resume <-chan struct{}) (held, bool) {
	free := make(chan bool)
	release := make(chan func(*session))
	retired := make(chan []<-chan struct{}, 1)
	if !sess.post(func() {
		free <- sess.free()
		if op := <-release; op != nil {
			op(sess)
		}
		retired <- sess.retiredProcesses()
		<-resume
	}) {
		return held{}, false
	}
	return held{<-free, release, retired}, true
}

// familyHold is a session's family with every descendant's goroutine held.
type familyHold struct {
	members []*session // the session, then every session beneath it, breadth-first
	holds   []held     // one per descendant, in members' order
	resume  chan struct{}
}

// holdFamily holds every session beneath sess. It runs on sess's goroutine.
//
// It walks the family breadth-first, holding each descendant's goroutine
// before it reads that descendant's children, and they stay held until the
// release, so none starts in between. A child is created only on its parent's
// goroutine, so the children read while their parent is running this or held
// are all of them. A hold posts only from an ancestor to its descendants, so
// two in one family cannot wait on each other.
func (sess *session) holdFamily() familyHold {
	s := sess.server
	family := familyHold{members: []*session{sess}, resume: make(chan struct{})}
	for i := 0; i < len(family.members); i++ {
		s.mu.Lock()
		children := s.children(family.members[i])
		s.mu.Unlock()
		for _, c := range children {
			if h, ok := c.hold(family.resume); ok {
				family.members, family.holds = append(family.members, c), append(family.holds, h)
			}
		}
	}
	return family
}

// free reports whether the session is free and every descendant was free
// when held.
func (f familyHold) free() bool {
	return f.members[0].free() && !slices.ContainsFunc(f.holds, func(h held) bool { return !h.free })
}

// apply runs op on each member's goroutine, deepest first, and returns
// the Reaped channels of all their processes, keeping the family held.
// A nil op leaves its state unchanged. The caller then releases the family.
func (f familyHold) apply(op func(*session)) []<-chan struct{} {
	var retired []<-chan struct{}
	for _, h := range slices.Backward(f.holds) {
		h.release <- op
		retired = append(retired, <-h.retired...)
	}
	root := f.members[0]
	if op != nil {
		op(root)
	}
	return append(retired, root.retiredProcesses()...)
}

func (f familyHold) release() { close(f.resume) }
