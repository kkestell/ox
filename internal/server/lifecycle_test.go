package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/store"
)

// TestLifecycle runs every creation path against every creation outcome, and
// every session role against every destructive action in every state, as
// tables. A model of the sessions, built from oxd's notifications, predicts
// whether oxd accepts or refuses each request and which reports it delivers,
// and the invariants are checked after every step. A new creation path or
// session role adds a row, and runs against every column.
func TestLifecycle(t *testing.T) {
	// A parallel subtest cannot set the environment, so the parent sets it
	// for the repositories the subtests make.
	gitEnv(t)
	t.Run("create", func(t *testing.T) {
		for _, path := range creationPaths {
			for _, outcome := range []creationOutcome{succeeds, launchFails, firstMessageRefused} {
				t.Run(path.name+"/"+outcome.String(), func(t *testing.T) {
					t.Parallel()
					newLifecycle(t).create(path, outcome)
				})
			}
		}
	})
	t.Run("act", func(t *testing.T) {
		for _, role := range lifecycleRoles {
			for _, action := range lifecycleActions {
				for _, state := range []roleState{holding, running, idle} {
					if action.dirty && !role.worktree || action.method == "session/unarchive" && state == running ||
						state == holding && !role.reports {
						continue // a session without a worktree is never dirty, an archived one runs nothing, and only a child and its parent hold reports
					}
					t.Run(role.name+"/"+action.name+"/"+state.String(), func(t *testing.T) {
						t.Parallel()
						newLifecycle(t).act(role, action, state)
					})
				}
			}
		}
	})
}

// Archiving a session archives every session beneath it, stops them all, and
// leaves them read-only, unlisted, and archived through a restart until
// unarchived.
func TestArchive(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}}},
	}}, MaxChildDepth: 2}
	configuring := make(chan struct{}, 1)
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return slowStop{configuringAgent{a, func(apply func()) { apply(); configuring <- struct{}{} }}}, err
	}
	harnesses := map[string]agent.Harness{"fake": {Start: start}}
	st := openStore(t)
	s, err := newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	notified := func(method, id string) {
		t.Helper()
		c.next(func(m message) bool { return m.Method == method && m.sessionID() == id })
	}
	refused := func(response message, code int, text string) {
		t.Helper()
		if response.Error == nil || response.Error.Code != code || response.Error.Message != text {
			t.Fatalf("got %+v, not the refusal %d %q", response.Error, code, text)
		}
	}
	workspace := addWorkspace(t, c, t.TempDir())
	a, k, g := createFamily(t, s, c, workspace, map[string]any{"effort": "low"})
	b := createFake(t, c, addWorkspace(t, c, t.TempDir()), "bystander", map[string]any{"effort": "low"})
	c.idle(b)

	t.Log("a session is not archived while its configuration runs")
	c.forget(b)
	c.call("session/configure", map[string]string{"session_id": b, "effort": "high"})
	<-configuring
	refused(c.request("session/archive", map[string]string{"session_id": b}), sessionBusy, "session is busy")
	for c.configured(b).Effort != "high" {
	}
	for _, m := range c.received(b) {
		if m.Method == "session/archived" {
			t.Fatal("a refused archive told clients the session was archived")
		}
	}

	t.Log("a session with a prompt held through a configuration is not archived")
	c.forget(b)
	c.call("session/configure", map[string]string{"session_id": b, "effort": "low"})
	<-configuring
	var held struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": b, "text": "held"}), &held)
	refused(c.request("session/archive", map[string]string{"session_id": b}), sessionBusy, "session is busy")
	if taken := c.update(b, "prompt"); taken.MessageID != held.MessageID {
		t.Fatalf("the configuration's end took %s, not the held prompt %s", taken.MessageID, held.MessageID)
	}
	c.idle(b)

	t.Log("a family with a busy grandchild is not archived")
	attach(t, s, k).messageChild(g, "approve Bash {}")
	asked := c.update(g, "approval")
	refused(c.request("session/archive", map[string]string{"session_id": a}), sessionBusy, "session is busy")
	for _, id := range []string{a, k, g} {
		for _, m := range c.received(id) {
			if m.Method == "session/archived" {
				t.Fatalf("a refused archive told clients %s was archived", id)
			}
		}
	}
	if got := archivedIn(t, c); got[a] || got[k] || got[g] {
		t.Fatalf("a refused archive archived %v", got)
	}
	c.call("session/approve", map[string]any{"session_id": g, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	reportsTaken(t, c, k, map[string]int{g: 1})
	reportsTaken(t, c, a, map[string]int{k: 1})

	t.Log("archiving a child archives its child, not its parent")
	c.call("session/archive", map[string]string{"session_id": k})
	for _, id := range []string{k, g} {
		notified("session/archived", id)
		c.update(id, "parked")
	}
	if got := archivedIn(t, c); got[a] || !got[k] || !got[g] {
		t.Fatalf("archiving the child marked %v", got)
	}
	c.call("session/unarchive", map[string]string{"session_id": k})
	notified("session/unarchived", k)
	notified("session/unarchived", g)
	if got := archivedIn(t, c); got[a] || got[k] || got[g] {
		t.Fatalf("unarchiving the child marked %v", got)
	}
	attach(t, s, a).messageChild(k, "back")
	reportsTaken(t, c, a, map[string]int{k: 1})
	attach(t, s, k).messageChild(g, "back")
	reportsTaken(t, c, k, map[string]int{g: 1})
	reportsTaken(t, c, a, map[string]int{k: 1})

	t.Log("a family with a busy member is not archived")
	c.call("session/send", map[string]string{"session_id": a, "text": "approve Bash {}"})
	asked = c.update(a, "approval")
	refused(c.request("session/archive", map[string]string{"session_id": a}), sessionBusy, "session is busy")
	for _, id := range []string{a, k} {
		for _, m := range c.received(id) {
			if m.Method == "session/archived" {
				t.Fatalf("a refused archive told clients %s was archived", id)
			}
		}
	}
	if got := archivedIn(t, c); got[a] || got[k] {
		t.Fatalf("a refused archive archived %v", got)
	}
	c.call("session/approve", map[string]any{"session_id": a, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	c.idle(a)

	t.Log("a session in the background is archived and stopped")
	bg := createFake(t, c, workspace, "first", map[string]any{"effort": "low"})
	c.call("session/send", map[string]string{"session_id": bg, "text": "background 60000"})
	for c.update(bg, "state").State != agent.StateBackground {
	}
	c.call("session/archive", map[string]string{"session_id": bg})
	notified("session/archived", bg)
	c.update(bg, "parked")

	t.Log("archiving the parent archives and stops every session beneath it before it replies")
	for _, id := range []string{a, k, g} {
		c.forget(id)
	}
	archive := c.send("session/archive", map[string]string{"session_id": a})
	parked := map[string]bool{}
	response := c.next(func(m message) bool {
		if m.Method == "session/update" {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == agent.UpdateParked {
				parked[m.sessionID()] = true
			}
		}
		return string(m.ID) == archive
	})
	if response.Error != nil {
		t.Fatalf("archiving the parent failed: %+v", response.Error)
	}
	for _, id := range []string{a, k, g} {
		if !parked[id] {
			t.Fatalf("the archive replied before %s parked; parked %v", id, parked)
		}
		notified("session/archived", id)
	}
	if got := archivedIn(t, c); !got[a] || !got[k] || !got[g] || got[b] {
		t.Fatalf("workspace/list marked %v", got)
	}

	t.Log("an archived session is read-only")
	refused(c.request("session/send", map[string]string{"session_id": a, "text": "hi"}), operationFailed, "session is archived")
	refused(c.request("session/configure", map[string]string{"session_id": a, "effort": "high"}), operationFailed, "session is archived")
	var settings agent.Settings
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": a}), &settings)
	if settings.Effort != "low" {
		t.Fatalf("a refused configuration changed the settings to %+v", settings)
	}
	refused(c.request("session/unarchive", map[string]string{"session_id": k}), operationFailed, "parent session is archived")

	t.Log("archived sessions stay archived through a restart")
	restarted, err := newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restarted.Close)
	if got := archivedIn(t, connect(t, restarted)); !got[a] || !got[k] || !got[g] || got[b] {
		t.Fatalf("after a restart workspace/list marked %v", got)
	}

	t.Log("unarchiving the parent unarchives every session beneath it")
	c.call("session/unarchive", map[string]string{"session_id": a})
	for _, id := range []string{a, k, g} {
		notified("session/unarchived", id)
	}
	c.call("session/send", map[string]string{"session_id": a, "text": "back"})
	c.idle(a)

	t.Log("a session without children is archived alone")
	c.call("session/archive", map[string]string{"session_id": g})
	notified("session/archived", g)
	if got := archivedIn(t, c); got[a] || got[k] || !got[g] {
		t.Fatalf("archiving the grandchild marked %v", got)
	}
	c.call("session/unarchive", map[string]string{"session_id": g})
	notified("session/unarchived", g)

	t.Log("an archived session can be deleted, and keeps its workspace")
	c.call("session/archive", map[string]string{"session_id": k})
	c.call("session/destroy", map[string]string{"session_id": k})
	c.call("session/archive", map[string]string{"session_id": a})
	refused(c.request("workspace/remove", map[string]string{"workspace_id": workspace}), operationFailed, "workspace has sessions")
	refused(c.request("session/unarchive", map[string]string{"session_id": g}), notFound, "session not found")
}

// slowStop delays each stop, so a reply that does not wait for its stops
// arrives before them.
type slowStop struct {
	configuringAgent
}

func (a slowStop) Stop() {
	time.Sleep(20 * time.Millisecond)
	a.configuringAgent.Stop()
}

// creationPath is a way a session is created: by the user with session/create,
// or by another session with an MCP tool.
type creationPath struct {
	name     string
	tool     bool
	worktree bool
	// create makes the session as caller, and returns the tool's text and
	// whether it is a refusal, or session/create's response.
	create func(l *lifecycle, caller *lifecycleSession) (string, bool)
}

var creationPaths = []creationPath{
	{name: "session/create", create: func(l *lifecycle, _ *lifecycleSession) (string, bool) {
		return l.createTop(false)
	}},
	{name: "session/create with worktree", worktree: true, create: func(l *lifecycle, _ *lifecycleSession) (string, bool) {
		return l.createTop(true)
	}},
	{name: "create_session", tool: true, create: func(l *lifecycle, caller *lifecycleSession) (string, bool) {
		return l.createChild(caller, "kid")
	}},
	{name: "create_top_level_session", tool: true, create: func(l *lifecycle, caller *lifecycleSession) (string, bool) {
		return l.createStarted(caller, false)
	}},
	{name: "create_top_level_session with worktree", tool: true, worktree: true, create: func(l *lifecycle, caller *lifecycleSession) (string, bool) {
		return l.createStarted(caller, true)
	}},
}

type creationOutcome int

const (
	succeeds creationOutcome = iota
	launchFails
	firstMessageRefused
)

func (o creationOutcome) String() string {
	return [...]string{"succeeds", "launch fails", "first message refused"}[o]
}

// create creates a session on path, from a session the user created, with
// the harness armed for outcome. A success is listed, stored, and broadcast,
// with its first prompt the user's or its starter's message, and its worktree
// and branch. A failure is refused and leaves no row, broadcast, worktree, or
// branch.
func (l *lifecycle) create(path creationPath, outcome creationOutcome) {
	t := l.t
	t.Helper()
	l.createTop(false)
	caller := l.sorted()[0]
	l.check(l.settle(), l.git())
	before := l.snapshot()
	if outcome != succeeds {
		l.arm(outcome == launchFails)
	}
	l.created = nil
	text, refused := path.create(l, caller)
	// A top-level session starts after its creation answers.
	listed := l.settle()
	l.armed.Store(nil)
	g := l.git()
	l.check(listed, g)
	child := path.name == "create_session"
	if outcome != succeeds && child {
		if !refused || len(l.created) > 0 {
			t.Fatalf("a creation that %s returned %q, %v, and published %v", outcome, text, refused, l.created)
		}
		before.unchanged(t, "a failed creation", l.snapshot())
		return
	}
	var result struct {
		SessionID string `json:"session_id"`
	}
	if refused || json.Unmarshal([]byte(text), &result) != nil || !slices.Equal(l.created, []string{result.SessionID}) {
		t.Fatalf("the creation returned %q, %v, and published %v", text, refused, l.created)
	}
	id := result.SessionID
	if _, ok := listed[id]; !ok {
		t.Fatalf("session %s is not listed", id)
	}
	if _, ok := l.stored()[id]; !ok {
		t.Fatalf("session %s is not stored", id)
	}
	worktree := listed[id].Worktree
	if (worktree != "") != path.worktree {
		t.Fatalf("session %s has worktree %q", id, worktree)
	}
	if path.worktree && !slices.Contains(g.branches, worktreeBranch(worktree)) {
		t.Fatalf("git has branches %v, without the worktree's", g.branches)
	}
	var got struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(l.request("session/get", map[string]string{"session_id": id}).Result, &got)
	if outcome != succeeds {
		// A top-level session is admitted before it starts, so a failed first
		// start leaves it listed and parked, its first input dropped and the
		// reason recorded. settle has delivered a tool caller its drop notice.
		reason := map[creationOutcome]string{launchFails: "harness cannot be launched", firstMessageRefused: "first message refused"}[outcome]
		sess := l.sessions[id]
		exited := slices.ContainsFunc(got.History, func(u agent.Update) bool { return u.Type == agent.UpdateExited && u.Error == reason })
		if sess.state != agent.StateParked || len(sess.dropped) != 1 || !exited {
			t.Fatalf("a creation that %s left session %s %s, dropping %+v, with history %+v", outcome, id, sess.state, sess.dropped, got.History)
		}
		if want := map[bool]string{true: caller.id}[path.tool]; sess.dropped[0].From != want {
			t.Fatalf("session %s dropped %+v, not a prompt from %q", id, sess.dropped[0], want)
		}
		if outcome == firstMessageRefused && got.History[len(got.History)-1].Type != agent.UpdateParked {
			t.Fatalf("session %s history did not end with parking after its first message was refused: %+v", id, got.History)
		}
		l.finish()
		return
	}
	i := slices.IndexFunc(got.History, func(u agent.Update) bool { return u.Type == agent.UpdatePrompt })
	switch {
	case i < 0:
		t.Fatalf("session %s has no prompt: %+v", id, got.History)
	case path.tool && got.History[i].From != caller.id:
		t.Fatalf("session %s's first prompt is not from %s: %+v", id, caller.id, got.History[i])
	case !path.tool && (got.History[i].From != "" || got.History[i].MessageID != l.firstMessageID):
		t.Fatalf("session %s's first prompt is not the user's %s: %+v", id, l.firstMessageID, got.History[i])
	}
	l.finish()
}

// lifecycleRole is one of the sessions in the family every act case builds:
// two sessions the user created in worktrees, which report to no one. The
// parent has a child, which reports to it. The starter has no children, and
// started a session and a session in a worktree, which report to no one.
type lifecycleRole struct {
	name     string
	worktree bool
	reports  bool // it sends or receives reports
	pick     func(f family) *lifecycleSession
}

type family struct{ parent, child, starter, started, startedWorktree *lifecycleSession }

var lifecycleRoles = []lifecycleRole{
	{name: "child", reports: true, pick: func(f family) *lifecycleSession { return f.child }},
	{name: "started", pick: func(f family) *lifecycleSession { return f.started }},
	{name: "started with worktree", worktree: true, pick: func(f family) *lifecycleSession { return f.startedWorktree }},
	{name: "starter", worktree: true, pick: func(f family) *lifecycleSession { return f.starter }},
	{name: "parent", worktree: true, reports: true, pick: func(f family) *lifecycleSession { return f.parent }},
}

type lifecycleAction struct {
	name   string
	method string
	dirty  bool // the target's worktree holds an untracked file
}

var lifecycleActions = []lifecycleAction{
	{name: "delete clean", method: "session/destroy"},
	{name: "delete dirty", method: "session/destroy", dirty: true},
	{name: "archive", method: "session/archive"},
	{name: "archive dirty", method: "session/archive", dirty: true},
	{name: "unarchive", method: "session/unarchive"},
}

type roleState int

const (
	holding roleState = iota // a report waits because its recipient cannot take it
	running                  // the target runs a turn
	idle
)

func (s roleState) String() string {
	return [...]string{"report held", "turn running", "idle"}[s]
}

// act builds the family, puts the role's session in state, and has oxd take
// action on it. The model predicts whether oxd refuses it; a refusal changes
// nothing. Then every running turn is interrupted, and every report must
// have been delivered once, unless its sender or recipient was deleted.
//
// In holding, the report waits because its recipient is paused.
func (l *lifecycle) act(role lifecycleRole, action lifecycleAction, state roleState) {
	t := l.t
	t.Helper()
	f := l.family()
	target := role.pick(f)
	unarchive := action.method == "session/unarchive"
	switch state {
	case running:
		l.startLong(target)
	case holding:
		reporter := target
		if target.recipient == "" {
			reporter = l.reporterOf(target)
		}
		recipient := l.sessions[reporter.recipient]
		l.startLong(recipient)
		if response := l.request("session/interrupt", map[string]string{"session_id": recipient.id}); response.Error != nil {
			t.Fatalf("session/interrupt: %+v", response.Error)
		}
		l.send(reporter, "held")
	case idle:
	}
	l.check(l.settle(), l.git())
	if state == holding && l.pendingReports() == 0 {
		t.Fatalf("no report is held: %s", l.describe())
	}
	if unarchive && !target.archived {
		l.predicted("session/archive", target)
		l.check(l.settle(), l.git())
	}
	if action.dirty {
		if err := os.WriteFile(filepath.Join(target.directory, "untracked.txt"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
		target.dirty = true
	}
	l.predicted(action.method, target)
	l.check(l.settle(), l.git())
	for _, sess := range l.sorted() {
		if sess.long {
			if response := l.request("session/interrupt", map[string]string{"session_id": sess.id}); response.Error != nil {
				t.Fatalf("session/interrupt: %+v", response.Error)
			}
		}
		// Release the user's pause so this family can drain its reports.
		if sess.paused && !sess.archived {
			if response := l.request("session/resume", map[string]string{"session_id": sess.id}); response.Error != nil {
				t.Fatalf("session/resume: %+v", response.Error)
			}
		}
	}
	l.check(l.settle(), l.git())
	if n := l.pendingReports(); n > 0 && !slices.ContainsFunc(l.sorted(), func(sess *lifecycleSession) bool { return sess.archived }) {
		t.Fatalf("%d reports were never delivered: %s", n, l.describe())
	}
	l.finish()
}

// reporterOf is a session that reports to target.
func (l *lifecycle) reporterOf(target *lifecycleSession) *lifecycleSession {
	i := slices.IndexFunc(l.sorted(), func(sess *lifecycleSession) bool { return sess.recipient == target.id })
	if i < 0 {
		l.t.Fatalf("no session reports to %s", target.id)
	}
	return l.sorted()[i]
}

// family builds the act cases' sessions: a session the user created in a
// worktree and its child, and a second one, with no children, and a session
// it started with and without a worktree, each settled, with the child's first
// report delivered.
func (l *lifecycle) family() family {
	t := l.t
	t.Helper()
	l.createTop(true)
	parent := l.sorted()[0]
	l.settle()
	if text, refused := l.createChild(parent, "kid"); refused {
		t.Fatalf("create_session returned %q", text)
	}
	l.settle()
	l.createTop(true)
	starter := l.sorted()[2]
	l.settle()
	if text, refused := l.createStarted(starter, false); refused {
		t.Fatalf("create_top_level_session returned %q", text)
	}
	l.settle()
	if text, refused := l.createStarted(starter, true); refused {
		t.Fatalf("create_top_level_session returned %q", text)
	}
	l.check(l.settle(), l.git())
	sessions := l.sorted()
	return family{sessions[0], sessions[1], sessions[2], sessions[3], sessions[4]}
}

// armedFailure is the creation failure a case has armed: the start of a
// session whose ID known does not hold fails, or its agent refuses its first
// Send.
type armedFailure struct {
	known  map[string]bool
	launch bool
}

// lifecycleSession is what the model knows of a live session.
type lifecycleSession struct {
	id        string
	order     int // how many sessions the model saw created before it
	directory string
	worktree  string
	parent    string // a child's parent, or ""
	recipient string // the session it reports to: a child's parent, or ""
	// starter is the session that started a top-level session, or "". It
	// hears only that the session dropped its first message.
	starter  string
	archived bool
	paused   bool
	state    string
	open     int  // inputs accepted whose turn has not ended
	long     bool // a long turn the case left running
	dirty    bool // an untracked file in its worktree
	deleting bool // its delete request is in flight
	awaiting bool // waiting for a top-level session's first start to queue its input or fail
	taken    int  // inputs taken into the running turn
	dropped  []agent.Update
}

type lifecycle struct {
	t         *testing.T
	repo      string
	worktrees string
	st        *store.Store
	armed     atomic.Pointer[armedFailure]

	s              *Server
	c              *client
	workspace      string
	firstMessageID string

	sessions map[string]*lifecycleSession
	queued   map[string]bool // the message IDs of the inputs sessions took
	pending  map[string]int  // reports made and not yet delivered, by sender
	starter  string          // the caller of the create_top_level_session in flight
	created  []string        // the sessions published since the case last cleared it
	branches []string        // the branches of every worktree session published
	order    int             // how many sessions the model has seen created
}

var lifecycleConfig = &config.Config{
	Harnesses:     map[string]config.Harness{"fake": {Models: []config.Model{{ID: "m"}}}},
	Titling:       config.Titling{Harness: "fake", Model: "m"},
	MaxChildDepth: 2,
}

func newLifecycle(t *testing.T) *lifecycle {
	t.Helper()
	l := &lifecycle{
		t: t, repo: newGitRepo(t), worktrees: t.TempDir(), st: openStore(t),
		sessions: map[string]*lifecycleSession{}, queued: map[string]bool{}, pending: map[string]int{},
	}
	start := func(options agent.Options) (agent.Agent, error) {
		f := l.armed.Load()
		if f == nil || f.known[options.SessionID] {
			return fake.Start(options)
		}
		if f.launch {
			return nil, errors.New("harness cannot be launched")
		}
		a, _ := fake.Start(options)
		refused := false
		return sendGateAgent{a, func(agent.Input) error {
			if refused {
				return nil
			}
			refused = true
			return errors.New("first message refused")
		}}, nil
	}
	s, err := open(l.st, lifecycleConfig, 0, map[string]agent.Harness{"fake": {Start: start, Ask: fake.Ask}}, MCP{}, l.worktrees, os.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	l.s, l.c = s, connect(t, s)
	l.workspace = addWorkspace(t, l.c, l.repo)
	return l
}

// arm has the harness fail to launch, or refuse the first message of, every
// session the model does not know yet.
func (l *lifecycle) arm(launch bool) {
	known := map[string]bool{}
	for id := range l.sessions {
		known[id] = true
	}
	l.armed.Store(&armedFailure{known: known, launch: launch})
}

// finish closes the server and applies every notification it sent, so a
// late report delivery fails the case.
func (l *lifecycle) finish() {
	l.t.Helper()
	l.s.Close()
	l.list()
}

// apply applies a message to the model, failing on a report delivery the
// model does not expect.
func (l *lifecycle) apply(m message) {
	t := l.t
	t.Helper()
	switch m.Method {
	case "session/created":
		var params struct {
			sessionInfo
		}
		json.Unmarshal(m.Params, &params)
		sess := &lifecycleSession{id: params.SessionID, order: l.order, directory: params.Directory, worktree: params.Worktree,
			archived: params.Archived, state: params.State}
		if params.Child != nil {
			sess.parent, sess.recipient = params.Child.ParentID, params.Child.ParentID
		} else {
			sess.starter = l.starter
		}
		// A top-level session is published before it starts with its first
		// input; a child, once its agent holds it.
		sess.awaiting = params.Child == nil
		if params.Child != nil && params.State == agent.StateRunning {
			sess.open, sess.taken = 1, 1
		}
		if sess.worktree != "" {
			l.branches = append(l.branches, worktreeBranch(sess.worktree))
		}
		l.order++
		l.sessions[sess.id] = sess
		l.created = append(l.created, sess.id)
	case "session/archived", "session/unarchived":
		if sess := l.sessions[m.sessionID()]; sess != nil {
			sess.archived = m.Method == "session/archived"
		}
	case "session/paused", "session/resumed":
		l.sessions[m.sessionID()].paused = m.Method == "session/paused"
	case "session/destroyed":
		id := m.sessionID()
		if sess := l.sessions[id]; sess != nil && sess.open != 0 {
			t.Fatalf("session %s destroyed with %d open inputs", id, sess.open)
		}
		delete(l.sessions, id)
		delete(l.pending, id)
		for sender := range l.pending {
			if sess := l.sessions[sender]; sess == nil || l.notified(sess) == id {
				delete(l.pending, sender)
			}
		}
	case "session/update":
		sess := l.sessions[m.sessionID()]
		if sess == nil {
			t.Fatalf("an update for session %s, which is not listed: %s", m.sessionID(), m.Params)
		}
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		switch u.Type {
		case agent.UpdateState:
			sess.state = u.State
		case agent.UpdateParked:
			sess.state = agent.StateParked
		case agent.UpdatePromptQueued:
			sess.awaiting = false
			sess.open++
			l.queued[u.MessageID] = true
			for _, r := range u.Reports {
				if l.pending[r.From] == 0 {
					t.Fatalf("session %s took a report from %s that was not pending: %+v", sess.id, r.From, u.Reports)
				}
				if sender := l.sessions[r.From]; sender == nil || l.notified(sender) != sess.id {
					t.Fatalf("session %s took a report from %s, which does not report to it", sess.id, r.From)
				}
				l.pending[r.From]--
			}
		case agent.UpdatePrompt:
			if l.queued[u.MessageID] {
				sess.taken++
			}
		case agent.UpdatePromptCancelled:
			// A first input a session could not take was never queued. A
			// dropped message's sender is told.
			sess.dropped = append(sess.dropped, u)
			if l.queued[u.MessageID] {
				sess.open--
			}
			if l.sessions[u.From] != nil {
				l.pending[sess.id]++
			}
		case agent.UpdateResult, agent.UpdateExited:
			if u.Type == agent.UpdateExited && sess.awaiting && len(sess.dropped) == 1 {
				// The first start dropped its input without opening a turn.
				sess.awaiting = false
			} else {
				if sess.taken <= 0 || sess.taken > sess.open {
					t.Fatalf("session %s received %s for message %q with %d taken and %d open inputs", sess.id, u.Type, u.MessageID, sess.taken, sess.open)
				}
				sess.open -= sess.taken
				sess.taken = 0
				sess.long = false
			}
			if l.sessions[sess.recipient] != nil && (u.Type != agent.UpdateExited || !l.beingDeleted(sess)) {
				l.pending[sess.id]++
			}
		}
	}
}

// notified is the session sess's reports and drop notices go to: its
// recipient, or the session that started it, which hears only of a dropped
// first message.
func (l *lifecycle) notified(sess *lifecycleSession) string {
	if sess.recipient != "" {
		return sess.recipient
	}
	return sess.starter
}

// next reads the client's next message.
func (l *lifecycle) next(waiting string) message {
	l.t.Helper()
	select {
	case m, ok := <-l.c.messages:
		if !ok {
			l.t.Fatal("connection closed")
		}
		return m
	case <-expiry(l.t):
		l.t.Fatalf("reached the test's deadline waiting for %s", waiting)
		return message{}
	}
}

// request sends a request and applies every notification until its response.
func (l *lifecycle) request(method string, params any) message {
	l.t.Helper()
	id := l.c.send(method, params)
	for {
		m := l.next("the response to " + method)
		if string(m.ID) == id {
			return m
		}
		l.apply(m)
	}
}

// tool calls an MCP tool as caller, applying notifications meanwhile, and
// returns its text and whether it is a refusal.
func (l *lifecycle) tool(caller, name string, arguments any) (string, bool) {
	l.t.Helper()
	type answer struct {
		text    string
		refused bool
		err     error
	}
	done := make(chan answer, 1)
	var runID string
	if name == "create_top_level_session" {
		runID = runningID(l.s, caller)
	}
	go func() {
		text, refused, err := callTool(l.s, caller, runID, name, arguments)
		done <- answer{text, refused, err}
	}()
	expired := expiry(l.t)
	for {
		select {
		case a := <-done:
			if a.err != nil {
				l.t.Fatalf("%s: %v", name, a.err)
			}
			return a.text, a.refused
		case m, ok := <-l.c.messages:
			if !ok {
				l.t.Fatal("connection closed")
			}
			l.apply(m)
		case <-expired:
			l.t.Fatalf("reached the test's deadline waiting for %s", name)
		}
	}
}

// callTool attaches as sessionID's MCP forwarder and calls a tool. It reads
// each reply by its ID, past the broadcasts the connection receives until
// mcp/attach takes it off the broadcast list.
func callTool(s *Server, sessionID, runID, name string, arguments any) (string, bool, error) {
	serverSide, clientSide := net.Pipe()
	go s.serveConn(serverSide)
	defer clientSide.Close()
	encoder, decoder := json.NewEncoder(clientSide), json.NewDecoder(clientSide)
	type reply struct {
		ID     int `json:"id"`
		Error  any `json:"error"`
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	var result reply
	for id, request := range []map[string]any{
		{"jsonrpc": "2.0", "id": 1, "method": "mcp/attach", "params": map[string]string{"session_id": sessionID, "run_id": runID}},
		{"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": map[string]any{"name": name, "arguments": arguments}},
	} {
		if err := encoder.Encode(request); err != nil {
			return "", false, err
		}
		for result.ID != id+1 {
			result = reply{}
			if err := decoder.Decode(&result); err != nil {
				return "", false, err
			}
		}
		if result.Error != nil {
			return "", false, fmt.Errorf("request %d failed: %v", id+1, result.Error)
		}
	}
	if len(result.Result.Content) != 1 {
		return "", false, fmt.Errorf("returned %+v", result.Result)
	}
	return result.Result.Content[0].Text, result.Result.IsError, nil
}

// createTop creates a session as the user and returns session/create's result
// and whether it failed.
func (l *lifecycle) createTop(worktree bool) (string, bool) {
	l.t.Helper()
	params := createParams(l.workspace)
	params["permission_mode"] = "yolo"
	params["worktree"] = worktree
	response := l.request("session/create", params)
	if response.Error != nil {
		return response.Error.Message, true
	}
	var result struct {
		SessionID string `json:"session_id"`
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(response.Result, &result)
	l.firstMessageID = result.MessageID
	// The answer precedes session/created.
	for l.sessions[result.SessionID] == nil {
		l.apply(l.next("session/created for " + result.SessionID))
	}
	return string(response.Result), false
}

func (l *lifecycle) createChild(caller *lifecycleSession, name string) (string, bool) {
	l.t.Helper()
	return l.tool(caller.id, "create_session", map[string]string{"name": name, "title": "Child", "message": "first"})
}

// createStarted applies the notifications oxd sent before the tool's answer
// while the caller is the starter the model gives a new top-level session.
func (l *lifecycle) createStarted(caller *lifecycleSession, worktree bool) (string, bool) {
	l.t.Helper()
	l.startLong(caller)
	l.starter = caller.id
	text, refused := l.tool(caller.id, "create_top_level_session", map[string]any{"title": "Started", "message": "first", "worktree": worktree})
	l.list()
	l.starter = ""
	for _, method := range []string{"session/interrupt", "session/resume"} {
		if r := l.request(method, map[string]string{"session_id": caller.id}); r.Error != nil {
			l.t.Fatal(r.Error)
		}
	}
	return text, refused
}

func (l *lifecycle) send(target *lifecycleSession, text string) {
	l.t.Helper()
	if target.parent != "" {
		if reply, refused := l.tool(target.parent, "send_message", map[string]string{"to": target.id, "text": text}); refused {
			l.t.Fatal(reply)
		}
		return
	}
	if response := l.request("session/send", map[string]string{"session_id": target.id, "text": text}); response.Error != nil {
		l.t.Fatalf("session/send: %+v", response.Error)
	}
}

// startLong sends the settled target its only new input. The MCP receipt
// can arrive before the observer reads the prompt that starts the turn.
func (l *lifecycle) startLong(target *lifecycleSession) {
	l.t.Helper()
	l.send(target, "wait 60000")
	for target.taken == 0 {
		l.apply(l.next("session " + target.id + " to take the wait input"))
	}
	target.long = true
}

// refusal is why oxd refuses method for target, or "" when it accepts it.
func (l *lifecycle) refusal(method string, target *lifecycleSession) string {
	switch method {
	case "session/destroy":
		if target.dirty {
			return "worktree has uncommitted changes"
		}
	case "session/archive":
		if l.busy(target) {
			return "session is busy"
		}
		if target.dirty {
			return "worktree has uncommitted changes"
		}
	case "session/unarchive":
		if parent := l.sessions[target.parent]; parent != nil && parent.archived {
			return "parent session is archived"
		}
	}
	return ""
}

// busy is whether sess or a session beneath it runs a long turn.
func (l *lifecycle) busy(sess *lifecycleSession) bool {
	return sess.long || slices.ContainsFunc(l.sorted(), func(other *lifecycleSession) bool { return other.parent == sess.id && l.busy(other) })
}

// beingDeleted includes descendants of the session named in the request.
func (l *lifecycle) beingDeleted(sess *lifecycleSession) bool {
	return sess != nil && (sess.deleting || l.beingDeleted(l.sessions[sess.parent]))
}

// predicted sends a request the model predicts oxd accepts or refuses, and
// checks the answer, and that a refusal changed nothing.
func (l *lifecycle) predicted(method string, target *lifecycleSession) {
	t := l.t
	t.Helper()
	before := l.snapshot()
	want := l.refusal(method, target)
	target.deleting = method == "session/destroy"
	response := l.request(method, map[string]string{"session_id": target.id})
	target.deleting = false
	got := ""
	if response.Error != nil {
		got = response.Error.Message
	}
	if got != want {
		t.Fatalf("%s of %s returned %q, not %q: %s", method, target.id, got, want, l.describe())
	}
	if got != "" {
		before.unchanged(t, "a refused "+method, l.snapshot())
	}
}

// lifecycleSnapshot is what a refused request or a failed creation leaves as
// it was: the list, the store, git, the worktree directory, and the reports
// waiting.
type lifecycleSnapshot struct {
	listed    map[string]listedSession
	stored    map[string]bool
	git       registrations
	worktrees int
	pending   map[string]int
}

// listedSession is what a snapshot keeps of a session's listing: whether it
// is archived, and its state, which a stopped turn changes.
type listedSession struct {
	archived bool
	state    string
}

func (l *lifecycle) snapshot() lifecycleSnapshot {
	l.t.Helper()
	listed := map[string]listedSession{}
	for id, sess := range l.list() {
		listed[id] = listedSession{sess.Archived, sess.State}
	}
	entries, err := os.ReadDir(l.worktrees)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		l.t.Fatal(err)
	}
	return lifecycleSnapshot{listed, l.stored(), l.git(), len(entries), maps.Clone(l.pending)}
}

func (before lifecycleSnapshot) unchanged(t *testing.T, what string, after lifecycleSnapshot) {
	t.Helper()
	switch {
	case !maps.Equal(before.listed, after.listed):
		t.Fatalf("%s changed the list from %v to %v", what, before.listed, after.listed)
	case !maps.Equal(before.stored, after.stored):
		t.Fatalf("%s changed the store from %v to %v", what, before.stored, after.stored)
	case !slices.Equal(before.git.worktrees, after.git.worktrees) || !slices.Equal(before.git.branches, after.git.branches):
		t.Fatalf("%s changed git from %+v to %+v", what, before.git, after.git)
	case before.worktrees != after.worktrees:
		t.Fatalf("%s left %d entries in the worktree directory, not %d", what, after.worktrees, before.worktrees)
	case !maps.Equal(before.pending, after.pending):
		t.Fatalf("%s changed the reports waiting from %v to %v", what, before.pending, after.pending)
	}
}

// stored is the store's sessions and whether each is archived.
func (l *lifecycle) stored() map[string]bool {
	l.t.Helper()
	workspaces, err := l.st.Workspaces()
	if err != nil {
		l.t.Fatal(err)
	}
	stored := map[string]bool{}
	for _, w := range workspaces {
		for _, sess := range w.Sessions {
			stored[sess.ID] = sess.Archived
		}
	}
	return stored
}

func (l *lifecycle) pendingReports() int {
	n := 0
	for _, reports := range l.pending {
		n += reports
	}
	return n
}

// settledLocally is whether every live session has no open input but the
// long turn the case left running, and every report waiting for a recipient
// that can take it has been delivered.
func (l *lifecycle) settledLocally() bool {
	for _, sess := range l.sessions {
		if sess.awaiting {
			return false
		}
		open := sess.open
		if sess.long {
			open--
		}
		if open < 0 {
			l.t.Fatalf("session %s ended more turns than it began", sess.id)
		}
		if open > 0 {
			return false
		}
	}
	for sender, n := range l.pending {
		recipient := l.sessions[l.notified(l.sessions[sender])]
		if n > 0 && recipient != nil && !recipient.archived && !recipient.paused {
			return false
		}
	}
	return true
}

// listing is workspace/list's sessions, by ID.
type listing map[string]sessionInfo

// settle applies notifications until the model is settled, confirming it
// with a listing that follows every notification already sent, and returns
// that listing.
func (l *lifecycle) settle() listing {
	l.t.Helper()
	for {
		for !l.settledLocally() {
			l.apply(l.next("the sessions to settle: " + l.describe()))
		}
		listed := l.list()
		if l.settledLocally() {
			return listed
		}
	}
}

func (l *lifecycle) list() listing {
	l.t.Helper()
	var listed struct {
		Workspaces []struct {
			Sessions []sessionInfo `json:"sessions"`
		} `json:"workspaces"`
	}
	json.Unmarshal(l.request("workspace/list", map[string]any{}).Result, &listed)
	sessions := listing{}
	for _, w := range listed.Workspaces {
		for _, sess := range w.Sessions {
			sessions[sess.SessionID] = sess
		}
	}
	return sessions
}

// describe is the model's sessions and pending reports, for a failure.
func (l *lifecycle) describe() string {
	var s string
	for _, sess := range l.sorted() {
		s += fmt.Sprintf("\n  %s state=%s open=%d long=%v archived=%v recipient=%s starter=%s pending=%d",
			sess.id, sess.state, sess.open, sess.long, sess.archived, sess.recipient, sess.starter, l.pending[sess.id])
	}
	return s
}

// registrations is the worktrees git registers, apart from the repository's
// own checkout, and the ox/ branches, both sorted.
type registrations struct{ worktrees, branches []string }

func (l *lifecycle) git() registrations {
	l.t.Helper()
	var worktrees []string
	for _, path := range registered(l.t, l.repo)[1:] {
		worktrees = append(worktrees, resolved(path))
	}
	slices.Sort(worktrees)
	return registrations{worktrees, oxBranches(l.t, l.repo)}
}

// resolved is path with its symlinks resolved, or path when it is gone.
func resolved(path string) string {
	if physical, err := filepath.EvalSymlinks(path); err == nil {
		return physical
	}
	return path
}

// check checks the invariants every settled step keeps: the list holds the
// model's sessions, a child of an archived session is archived, an archived
// session is parked, git registers every unarchived session's worktree,
// and every worktree session published keeps its
// branch.
func (l *lifecycle) check(listed listing, g registrations) {
	t := l.t
	t.Helper()
	if !slices.Equal(slices.Sorted(maps.Keys(listed)), slices.Sorted(maps.Keys(l.sessions))) {
		t.Fatalf("workspace/list has %v, the model %s", slices.Sorted(maps.Keys(listed)), l.describe())
	}
	var worktrees []string
	for id, sess := range l.sessions {
		got := listed[id]
		if got.Archived != sess.archived || got.Worktree != sess.worktree {
			t.Fatalf("workspace/list has %+v, the model %+v", got, *sess)
		}
		if parent := l.sessions[sess.parent]; parent != nil && parent.archived && !sess.archived {
			t.Fatalf("session %s is not archived, and its parent %s is", id, parent.id)
		}
		if sess.archived && sess.state != agent.StateParked {
			t.Fatalf("archived session %s is %s, not parked", id, sess.state)
		}
		if sess.worktree != "" && !sess.archived {
			worktrees = append(worktrees, resolved(sess.worktree))
		}
	}
	slices.Sort(worktrees)
	if !slices.Equal(g.worktrees, worktrees) {
		t.Fatalf("git registers %v, the sessions have %v", g.worktrees, worktrees)
	}
	if branches := slices.Sorted(slices.Values(l.branches)); !slices.Equal(g.branches, branches) {
		t.Fatalf("git has branches %v, the worktree sessions made %v", g.branches, branches)
	}
}

// sorted is the model's sessions, oldest first.
func (l *lifecycle) sorted() []*lifecycleSession {
	sessions := slices.Collect(maps.Values(l.sessions))
	slices.SortFunc(sessions, func(a, b *lifecycleSession) int { return a.order - b.order })
	return sessions
}
