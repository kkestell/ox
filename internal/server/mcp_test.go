package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/store"
)

type snapshotReadAgent struct {
	agent.Agent
	read func()
}

func (a snapshotReadAgent) Snapshot() agent.Snapshot {
	a.read()
	return a.Agent.Snapshot()
}

func TestListSessionsReadsEachSessionFromItsOwner(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	const caller, first, last = "caller-session", "first-session", "last-session"
	storeParked(t, st, dir, &store.Session{ID: caller, Harness: "fake"}, &store.Session{ID: first, Harness: "fake"}, &store.Session{ID: last, Harness: "fake"})
	read, release := make(chan struct{}), make(chan struct{})
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"fake": {Start: func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		if o.SessionID == first {
			return snapshotReadAgent{a, func() { close(read) }}, err
		}
		return snapshotReadAgent{a, func() { <-release }}, err
	}}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	unblock := sync.OnceFunc(func() { close(release) })
	t.Cleanup(unblock)
	c := connect(t, s)
	c.call("session/send", map[string]string{"session_id": first, "text": "label for " + first})
	c.next(func(m message) bool { return m.Method == "session/labeled" && m.sessionID() == first })
	c.call("session/send", map[string]string{"session_id": last, "text": "background 60000"})
	for c.update(last, "state").State != agent.StateBackground {
	}
	mcp := attach(t, s, caller)
	listing := mcp.send("tools/call", map[string]any{"name": "list_sessions"})
	select {
	case <-read:
	case <-expiry(t):
		t.Fatal("list_sessions did not read the first session")
	}
	// The owner must finish its list read before it handles destroy. The
	// tool can't assemble its response yet, because the other read is gated.
	c.call("session/destroy", map[string]string{"session_id": first})
	unblock()
	response := mcp.response(listing)
	var result struct {
		IsError bool                    `json:"isError"`
		Content []struct{ Text string } `json:"content"`
	}
	var sessions []struct {
		SessionID string `json:"session_id"`
		Label     string `json:"label"`
		State     string `json:"state"`
	}
	if response.Error != nil || json.Unmarshal(response.Result, &result) != nil || result.IsError || len(result.Content) != 1 ||
		json.Unmarshal([]byte(result.Content[0].Text), &sessions) != nil || len(sessions) != 2 ||
		sessions[0].SessionID != first || sessions[0].Label != "label for "+first {
		t.Fatalf("listing lost the session read before deletion: %+v (%s)", sessions, response.Result)
	}
	if sessions[1].SessionID != last || sessions[1].State != agent.StateBackground {
		t.Fatalf("listing did not report the background state: %+v", sessions[1])
	}
}

func TestReadSession(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	const caller, short, long, multibyte, tight, background = "caller-session", "short-session", "long-session", "multibyte-session", "tight-session", "background-session"
	storeParked(t, st, dir, &store.Session{ID: caller, Harness: "fake"}, &store.Session{ID: short, Harness: "fake"}, &store.Session{ID: long, Harness: "fake"}, &store.Session{ID: multibyte, Harness: "fake"}, &store.Session{ID: tight, Harness: "fake"}, &store.Session{ID: background, Harness: "fake"})
	at := time.Date(2026, 11, 20, 9, 30, 0, 0, time.Local)
	stamp := "2026-11-20 09:30:00 " + at.Format("-0700")
	seed := func(id string, updates ...agent.Update) {
		t.Helper()
		for _, u := range updates {
			data, err := json.Marshal(u)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := st.AddEvent(id, store.Event{CreatedAt: at, Data: data}); err != nil {
				t.Fatal(err)
			}
		}
	}
	longInput := `{"description":"` + strings.Repeat("x", 300) + `"}`
	seed(short,
		agent.Update{Type: "prompt", MessageID: "m1", Text: "hi"},
		agent.Update{Type: "prompt", MessageID: "m3", Text: "see", Images: []agent.Image{{ID: "i1"}, {ID: "i2"}}},
		agent.Update{Type: "prompt", MessageID: "m4", Images: []agent.Image{{ID: "i3"}}},
		agent.Update{Type: "prompt", MessageID: "m2", Text: "hello", From: "other", FromLabel: "Other label"},
		agent.Update{Type: "text_delta", MessageID: "m2", Text: "Hello there"},
		agent.Update{Type: "tool_use", ToolUseID: "t1", ToolName: "Bash", Input: json.RawMessage(longInput)},
		agent.Update{Type: "tool_result", ToolUseID: "t1", Result: &agent.Result{Text: "secret output", IsError: true}},
		agent.Update{Type: "tool_use", ToolUseID: "t2", ToolName: "Read", Input: json.RawMessage(`{ "a": 1 }`)},
		agent.Update{Type: "tool_result", ToolUseID: "t2", Result: &agent.Result{Text: "secret output"}},
		agent.Update{Type: "result", Result: &agent.Result{Text: "Hello there"}},
		agent.Update{Type: "result", Result: &agent.Result{Text: "boom", IsError: true}},
		agent.Update{Type: "exited", Error: "process died"},
		agent.Update{Type: "parked"},
	)
	filler := func(c string, n int) string { return strings.Repeat(c, n) }
	seed(long, agent.Update{Type: "text_delta", MessageID: "m0", Text: filler("0", 10000)})
	for i := 1; i <= 5; i++ {
		seed(long, agent.Update{Type: "text_delta", MessageID: fmt.Sprint("m", i), Text: filler(fmt.Sprint(i), 3000)})
	}
	// The multibyte session's entries fit the page by runes, not bytes.
	seed(multibyte,
		agent.Update{Type: "text_delta", MessageID: "m0", Text: filler("é", 10000)},
		agent.Update{Type: "text_delta", MessageID: "m1", Text: filler("é", 3000)},
		agent.Update{Type: "text_delta", MessageID: "m2", Text: filler("ü", 3000)},
	)
	// Each tight entry is 20,000 runes, so two fit a page only without their
	// 2-rune separator.
	seed(tight,
		agent.Update{Type: "text_delta", MessageID: "m0", Text: filler("a", 3989)},
		agent.Update{Type: "text_delta", MessageID: "m1", Text: filler("b", 3989)},
	)
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	mcp := attach(t, s, caller)
	read := func(arguments map[string]any) (string, bool) {
		t.Helper()
		return mcp.tool("read_session", arguments)
	}

	want := strings.Join([]string{
		"[" + stamp + "] User: hi",
		"[" + stamp + "] User: see [images: 2]",
		"[" + stamp + "] User: [images: 1]",
		"[" + stamp + "] Message from Other label (other) [taken m2]: hello",
		"Assistant: Hello there",
		"Tool: Bash " + strings.Repeat("x", 80) + "… (failed)",
		"Tool: Read",
		"(turn finished)",
		"Error: boom",
		"Exited: process died",
		"(parked)",
	}, "\n\n")
	if got, refused := read(map[string]any{"to": short}); refused || got != want {
		t.Fatalf("read_session returned %q, %v; want %q", got, refused, want)
	}

	// The long session has six entries, then the parked event recorded when it
	// loaded, which is not rendered but holds index 6.
	delta := func(c string, n int) string { return "Assistant: " + filler(c, n) }
	earlier := func(cursor int) string {
		return fmt.Sprintf("Earlier entries: call read_session with cursor %d.\n\n", cursor)
	}
	for _, page := range []struct {
		to     string
		cursor any
		want   string
	}{
		{long, nil, earlier(4) + delta("4", 3000) + "\n\n" + delta("5", 3000)},
		{long, 4, earlier(2) + delta("2", 3000) + "\n\n" + delta("3", 3000)},
		{long, 2, earlier(1) + delta("1", 3000)},
		{long, 1, string([]rune(delta("0", 10000))[:8000]) + "…"},
		{multibyte, nil, earlier(1) + delta("é", 3000) + "\n\n" + delta("ü", 3000)},
		{multibyte, 1, string([]rune(delta("é", 10000))[:8000]) + "…"},
		{tight, nil, earlier(1) + delta("b", 3989)},
		{tight, 1, delta("a", 3989)},
	} {
		arguments := map[string]any{"to": page.to}
		if page.cursor != nil {
			arguments["cursor"] = page.cursor
		}
		if got, refused := read(arguments); refused || got != page.want+"\n\n(parked)" {
			t.Fatalf("read_session %s %v returned %d runes (refused %v), starting %.80q; want %.80q", page.to, page.cursor, len([]rune(got)), refused, got, page.want)
		}
	}
	c := connect(t, s)
	c.call("session/send", map[string]string{"session_id": background, "text": "background 60000"})
	for c.update(background, "state").State != agent.StateBackground {
	}
	if got, refused := read(map[string]any{"to": background}); refused || !strings.HasSuffix(got, "(turn finished)\n\n(background)") {
		t.Fatalf("read_session on a session in the background returned %q, %v", got, refused)
	}

	if got, refused := read(map[string]any{"to": 5}); !refused || got != "invalid arguments" {
		t.Errorf("undecodable arguments returned %q, %v", got, refused)
	}
	for _, cursor := range []int{0, 8} {
		if got, refused := read(map[string]any{"to": long, "cursor": cursor}); !refused || got != "cursor out of range" {
			t.Errorf("cursor %d returned %q, %v", cursor, got, refused)
		}
	}
}

// Claude in a session starts children, down to the configured depth, which
// take its settings and directory unless the call overrides them, hear from it
// first, list beneath it, show their own directory's files, and outlive a
// restart.
func TestCreateSession(t *testing.T) {
	models := []config.Model{
		{ID: "m", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}},
		{ID: "n", Efforts: []config.Option{{ID: "medium"}}},
	}
	cfg := &config.Config{Harnesses: map[string]config.Harness{
		"fake":   {Models: models},
		"broken": {Models: models},
		"other":  {Models: models},
	}, MaxChildDepth: 2}
	var startedMu sync.Mutex
	started := map[string]string{} // each started session's Options.Workspace
	startedIn := func(id string) string {
		startedMu.Lock()
		defer startedMu.Unlock()
		return started[id]
	}
	harnesses := map[string]agent.Harness{
		"fake": {Start: func(o agent.Options) (agent.Agent, error) {
			startedMu.Lock()
			started[o.SessionID] = o.Workspace
			startedMu.Unlock()
			return fake.Start(o)
		}},
		"broken": {Start: func(agent.Options) (agent.Agent, error) { return nil, errors.New("no such harness binary") }},
		"other":  {Start: fake.Start},
	}
	st := openStore(t)
	s, err := newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sub", "only-in-sub.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	workspaceID := addWorkspace(t, c, dir)
	a := createFake(t, c, workspaceID, "parent A", map[string]any{"effort": "high"})
	idle := func(c *client, id string) {
		c.idle(id)
	}
	idle(c, a)
	fromA := attach(t, s, a)

	// createdChild returns the child and directory session/created carried,
	// which is the first a client hears of the child.
	createdChild := func(c *client, id string) (store.Child, string) {
		t.Helper()
		var params struct {
			Label     string          `json:"label"`
			Directory string          `json:"directory"`
			Child     json.RawMessage `json:"child"`
			State     string          `json:"state"`
		}
		first := c.next(func(m message) bool { return m.Method != "" && m.sessionID() == id })
		if first.Method != "session/created" {
			t.Fatalf("the client heard %s about child %s before session/created", first.Method, id)
		}
		json.Unmarshal(first.Params, &params)
		if params.State != "running" {
			t.Fatalf("session/created published child %s %q, not running", id, params.State)
		}
		var child *store.Child
		var fields map[string]any
		if json.Unmarshal(params.Child, &child); child == nil {
			t.Fatalf("session/created for %s has no child", id)
		}
		if json.Unmarshal(params.Child, &fields); fields["directory"] != nil {
			t.Fatalf("session/created for %s carried a directory in its child: %s", id, params.Child)
		}
		if params.Label != child.Title {
			t.Fatalf("session/created labeled child %s %q, not its title %q", id, params.Label, child.Title)
		}
		return *child, params.Directory
	}

	// firstMessage returns the prompt a child's history starts with. The child
	// holds it before it is published, so a client reads it from session/get.
	firstMessage := func(id string) agent.Update {
		t.Helper()
		var got struct {
			History []agent.Update `json:"history"`
		}
		json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
		if len(got.History) == 0 || got.History[0].Type != agent.UpdatePrompt {
			t.Fatalf("child %s's history does not start with its first message: %+v", id, got.History)
		}
		return got.History[0]
	}

	t.Log("a child takes its parent's settings and directory and hears from it first")
	worker := fromA.child(map[string]string{"name": "worker", "title": " Worker ", "message": "hello child"})
	if want := (childResult{SessionID: worker.SessionID, Name: "worker", Harness: "fake",
		Model: "m", Effort: "high", PermissionMode: "manual", Directory: dir}); worker != want {
		t.Fatalf("create_session returned %+v, not %+v", worker, want)
	}
	workerChild := store.Child{ParentID: a, Name: "worker", Title: "Worker"}
	if got, directory := createdChild(c, worker.SessionID); got != workerChild || directory != dir {
		t.Fatalf("session/created carried %+v in %q", got, directory)
	}
	if taken := firstMessage(worker.SessionID); taken.From != a || taken.FromLabel != "parent A" || taken.FromName != "" || taken.Text != "hello child" {
		t.Fatalf("the child did not take the message from its parent: %+v", taken)
	}
	if echoed := c.update(worker.SessionID, "result").Result.Text; !strings.Contains(echoed, "not the user") || !strings.Contains(echoed, "final reply to "+a+" unless the user also prompted you") {
		t.Fatalf("the child's first message did not say its reply reaches its parent: %q", echoed)
	}
	if got := startedIn(worker.SessionID); got != dir {
		t.Fatalf("the child started in %q, not %q", got, dir)
	}
	idle(c, worker.SessionID)
	c.call("session/send", map[string]string{"session_id": worker.SessionID, "text": "from the user"})
	idle(c, worker.SessionID)
	for _, m := range c.received(worker.SessionID) {
		if m.Method == "session/labeled" {
			t.Fatalf("a prompt relabeled the child: %s", m.Params)
		}
	}

	if got := allListed(t, c); len(got) != 2 || got[0].WorkspaceID != workspaceID || got[1].WorkspaceID != workspaceID ||
		got[0].SessionID != a || got[0].Directory != dir || got[0].Child != nil ||
		got[1].SessionID != worker.SessionID || got[1].Label != "Worker" || got[1].Directory != dir || got[1].Child == nil || *got[1].Child != workerChild {
		t.Fatalf("workspace/list listed %+v", got)
	}
	if text, _ := fromA.tool("list_sessions", map[string]any{}); !strings.Contains(text, `"session_id":"`+worker.SessionID+`","label":"Worker"`) {
		t.Fatalf("list_sessions listed %s", text)
	}

	t.Log("the call overrides the model and directory")
	other := fromA.child(map[string]string{"name": "other", "title": "Other", "message": "hi", "model": "n"})
	if other.Model != "n" || other.Effort != "medium" {
		t.Fatalf("a child on model n got %+v", other)
	}
	low := fromA.child(map[string]string{"name": "low", "title": "Low", "message": "hi", "effort": "low"})
	if low.Model != "m" || low.Effort != "low" {
		t.Fatalf("a child at effort low got %+v", low)
	}
	abs := fromA.child(map[string]string{"name": "abs", "title": "Abs", "message": "hi", "dir": filepath.Join(dir, "sub")})
	if abs.Directory != filepath.Join(dir, "sub") {
		t.Fatalf("a child in an absolute dir has directory %q", abs.Directory)
	}
	sub := fromA.child(map[string]string{"name": "sub", "title": "Sub", "message": "hi", "dir": "sub"})
	if sub.Directory != dir+"/sub" {
		t.Fatalf("a child in sub has directory %q", sub.Directory)
	}
	if got := startedIn(sub.SessionID); got != dir+"/sub" {
		t.Fatalf("the child in sub started in %q", got)
	}
	if _, directory := createdChild(c, sub.SessionID); directory != dir+"/sub" {
		t.Fatalf("session/created put the child in sub in %q", directory)
	}
	if listed := allListed(t, c); listed[len(listed)-1].SessionID != sub.SessionID || listed[len(listed)-1].WorkspaceID != workspaceID ||
		listed[len(listed)-1].Directory != dir+"/sub" {
		t.Fatalf("workspace/list listed the child in sub as %+v", listed[len(listed)-1])
	}
	if names := dirNames(t, sub.Directory); !slices.Equal(names, []string{"only-in-sub.txt"}) {
		t.Fatalf("the child in sub's folder holds %v", names)
	}
	reportsTaken(t, c, a, map[string]int{worker.SessionID: 1, other.SessionID: 1, low.SessionID: 1, abs.SessionID: 1, sub.SessionID: 1})
	// A child on any harness takes its parent's permission mode.
	c.call("session/configure", map[string]string{"session_id": a, "permission_mode": "auto"})
	if auto := fromA.child(map[string]string{"name": "auto", "title": "Auto", "message": "hi", "harness": "other", "model": "m"}); auto.Harness != "other" || auto.PermissionMode != agent.Auto {
		t.Fatalf("a child on another harness of an auto parent got %+v", auto)
	}

	t.Log("refusals")
	if text, refused := fromA.tool("create_session", []string{"worker"}); !refused || text != "invalid arguments" {
		t.Fatalf("create_session with an array returned %q, %v", text, refused)
	}
	for _, refusal := range []struct {
		arguments map[string]string
		want      string
	}{
		{map[string]string{"name": "Bad", "title": "T", "message": "hi"}, "name must be lowercase letters, digits, and hyphens, starting with a letter or digit"},
		{map[string]string{"name": "x", "title": "  ", "message": "hi"}, "title must be one line of 1 to 48 characters"},
		{map[string]string{"name": "x", "title": strings.Repeat("t", 49), "message": "hi"}, "title must be one line of 1 to 48 characters"},
		{map[string]string{"name": "x", "title": "two\nlines", "message": "hi"}, "title must be one line of 1 to 48 characters"},
		{map[string]string{"name": "x", "title": "T", "message": " "}, "message is required"},
		{map[string]string{"name": "x", "title": "T", "message": "hi", "dir": "missing"}, "dir must be an existing directory"},
		{map[string]string{"name": "x", "title": "T", "message": "hi", "harness": "nope"}, `harness "nope" is not configured`},
		{map[string]string{"name": "x", "title": "T", "message": "hi", "harness": "broken"}, "model is required with another harness"},
		{map[string]string{"name": "x", "title": "T", "message": "hi", "model": "x"}, `model "x" is not configured`},
		{map[string]string{"name": "worker", "title": "T", "message": "hi"}, `a child named "worker" already exists`},
	} {
		if text, refused := fromA.tool("create_session", refusal.arguments); !refused || text != refusal.want {
			t.Fatalf("create_session %v returned %q, %v, not the refusal %q", refusal.arguments, text, refused, refusal.want)
		}
	}

	for _, tc := range []struct{ dir, reason string }{{"", "not a git repository"}, {"missing", "dir and worktree cannot be used together"}} {
		args := map[string]any{"name": "isolated", "title": "Isolated", "message": "hi", "worktree": true, "dir": tc.dir}
		if text, refused := fromA.tool("create_session", args); !refused || !strings.Contains(text, tc.reason) {
			t.Fatalf("invalid worktree: %q, refused=%v", text, refused)
		}
	}

	t.Log("a child starts a child of its own, down to the configured depth")
	fromWorker := attach(t, s, worker.SessionID)
	leaf := fromWorker.child(map[string]string{"name": "leaf", "title": "Leaf", "message": "hello grandchild"})
	if got, directory := createdChild(c, leaf.SessionID); got != (store.Child{ParentID: worker.SessionID, Name: "leaf", Title: "Leaf"}) || directory != dir {
		t.Fatalf("session/created for the grandchild carried %+v in %q", got, directory)
	}
	if taken := firstMessage(leaf.SessionID); taken.From != worker.SessionID || taken.FromLabel != "Worker" || taken.FromName != "worker" || taken.Text != "hello grandchild" {
		t.Fatalf("the grandchild did not take the message from its parent: %+v", taken)
	}
	if text, refused := attach(t, s, leaf.SessionID).tool("create_session", map[string]string{"name": "x", "title": "T", "message": "hi"}); !refused || text != "child sessions nest at most 2 deep" {
		t.Fatalf("the grandchild's create_session returned %q, %v", text, refused)
	}

	t.Log("a child whose harness cannot be launched leaves no trace")
	if text, refused := fromA.tool("create_session", map[string]string{"name": "doomed", "title": "Doomed", "message": "hi", "harness": "broken", "model": "m"}); !refused || text != "no such harness binary" {
		t.Fatalf("create_session on a broken harness returned %q, %v", text, refused)
	}
	c.call("harness/list", map[string]any{})
	for _, m := range c.created() {
		if strings.Contains(string(m.Params), `"name":"doomed"`) {
			t.Fatalf("a child whose harness cannot be launched was published: %s", m.Params)
		}
	}
	fromA.child(map[string]string{"name": "doomed", "title": "Doomed", "message": "hi"})

	t.Log("children outlive a restart")
	before := allListed(t, c)
	s.Close()
	startedMu.Lock()
	clear(started)
	startedMu.Unlock()
	s, err = newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c = connect(t, s)
	after := allListed(t, c)
	if len(after) != len(before) {
		t.Fatalf("after a restart workspace/list listed %+v, not %+v", after, before)
	}
	for i := range before {
		if after[i].SessionID != before[i].SessionID || after[i].WorkspaceID != before[i].WorkspaceID || after[i].Label != before[i].Label || after[i].Directory != before[i].Directory ||
			(after[i].Child == nil) != (before[i].Child == nil) || after[i].Child != nil && *after[i].Child != *before[i].Child {
			t.Fatalf("after a restart workspace/list listed %+v, not %+v", after[i], before[i])
		}
	}
	if _, refused := attach(t, s, a).tool("send_message", map[string]string{"to": sub.SessionID, "text": "again"}); refused {
		t.Fatal("send_message to the restored child was refused")
	}
	c.update(sub.SessionID, "prompt")
	if got := startedIn(sub.SessionID); got != dir+"/sub" {
		t.Fatalf("the restored child in sub started in %q", got)
	}

	c.call("session/destroy", map[string]string{"session_id": a})
	if remaining := allListed(t, c); len(remaining) != 0 {
		t.Fatalf("deleting the parent left %+v", remaining)
	}

	t.Log("a worktree session's children share its worktree, and no other session's are started there")
	repo := gitRepo(t)
	var owner listedEntry
	{
		var created struct {
			SessionID string `json:"session_id"`
		}
		params := createParams(addWorkspace(t, c, filepath.Join(repo, "sub")))
		params["effort"] = "high"
		json.Unmarshal(c.call("session/create", params), &created)
		owner = listed(t, c, created.SessionID)
	}
	// The server makes worktrees in the system's temporary directory.
	t.Cleanup(func() { os.RemoveAll(owner.Worktree) })
	fromOwner := attach(t, s, owner.SessionID)
	kid := fromOwner.child(map[string]string{"name": "kid", "title": "Kid", "message": "hi"})
	if kid.Directory != owner.Directory {
		t.Fatalf("a child of the worktree session got %+v", kid)
	}
	if got := listed(t, c, kid.SessionID); got.Directory != owner.Directory || got.Worktree != "" {
		t.Fatalf("the child of the worktree session was listed %+v", got)
	}
	c.call("session/destroy", map[string]string{"session_id": kid.SessionID})
	if _, err := os.Stat(owner.Directory); err != nil {
		t.Fatalf("deleting the child removed its parent's worktree: %v", err)
	}
	c.call("session/configure", map[string]string{"session_id": owner.SessionID, "permission_mode": "yolo"})
	activeOwner, finishOwner := activeCaller(t, s, c, owner.SessionID)
	writeFiles(t, owner.Worktree, map[string]string{".worktreeinclude": ".env\n", "parent.txt": "branch only"})
	runGit(t, "-C", owner.Worktree, "add", ".")
	runGit(t, "-C", owner.Worktree, "commit", "-qm", "parent's work")
	head := runGit(t, "-C", owner.Worktree, "rev-parse", "HEAD")
	writeFiles(t, owner.Worktree, map[string]string{"sub/file.txt": "dirty", ".env": "parent config"})
	isolated := activeOwner.child(map[string]any{"name": "isolated", "title": "Isolated", "message": "hi", "worktree": true})
	root := isolated.Worktree
	if root == "" || root == owner.Worktree || isolated.Directory != filepath.Join(root, "sub") || startedIn(isolated.SessionID) != isolated.Directory {
		t.Fatalf("wrong checkout: %+v", isolated)
	}
	if got := listed(t, c, isolated.SessionID); got.Child == nil || got.Child.ParentID != owner.SessionID || got.Worktree != root || got.Directory != isolated.Directory {
		t.Fatalf("listed isolated child: %+v", got)
	}
	if runGit(t, "-C", root, "rev-parse", "HEAD") != head || runGit(t, "-C", root, "branch", "--show-current") != "ox/"+isolated.SessionID || runGit(t, "-C", root, "status", "--porcelain") != "" {
		t.Fatal("child did not start clean on its own branch at the parent's commit")
	}
	if b, err := os.ReadFile(filepath.Join(root, ".env")); err != nil || string(b) != "parent config" {
		t.Fatalf("child .env: %q, %v", b, err)
	}
	sharing := attach(t, s, isolated.SessionID).child(map[string]string{"name": "shared", "title": "Shared", "message": "hi"})
	if sharing.Worktree != "" || sharing.Directory != isolated.Directory {
		t.Fatalf("sharing child: %+v", sharing)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(root, alias); err != nil {
		t.Fatal(err)
	}
	placements := []string{root, alias}
	base := filepath.Base(root)
	folded := strings.ToUpper(base)
	if folded == base {
		folded = strings.ToLower(base)
	}
	caseAlias := filepath.Join(filepath.Dir(root), folded, "sub")
	if folded != base && exists(caseAlias) {
		placements = append(placements, caseAlias)
		if r := c.request("workspace/create", map[string]string{"path": caseAlias}); r.Error == nil || r.Error.Message != "path is inside a session's worktree" {
			t.Fatalf("registering a child worktree under a case alias: %+v", r)
		}
	}
	for _, into := range placements {
		if text, refused := activeOwner.tool("create_session", map[string]string{"name": "sibling", "title": "Sibling", "message": "hi", "dir": into}); !refused || text != "dir is in another session's worktree" {
			t.Fatalf("sibling placement: %q, %v", text, refused)
		}
	}
	if b, err := os.ReadFile(filepath.Join(owner.Directory, "file.txt")); err != nil || string(b) != "dirty" || runGit(t, "-C", owner.Worktree, "branch", "--show-current") != worktreeBranch(owner.Worktree) {
		t.Fatal("parent's work changed")
	}
	runGit(t, "-C", owner.Worktree, "restore", "sub/file.txt")
	middle := activeOwner.child(map[string]string{"name": "middle", "title": "Middle", "message": "hi", "dir": filepath.Dir(dir)})
	finishOwner()
	c.idle(middle.SessionID)
	activeMiddle, finishMiddle := activeCaller(t, s, c, middle.SessionID)
	grandchild := activeMiddle.child(map[string]string{"name": "grand", "title": "Grand", "message": "hi", "dir": owner.Directory})
	finishMiddle()
	if grandchild.Directory != owner.Directory {
		t.Fatalf("a grandchild of the worktree session in its worktree got %+v", grandchild)
	}
	local := createFake(t, c, workspaceID, "first", map[string]any{"effort": "high"})
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(owner.Directory, link); err != nil {
		t.Fatal(err)
	}
	fromLocal := attach(t, s, local)
	for i, into := range []string{owner.Directory, link} {
		if text, refused := fromLocal.tool("create_session", map[string]string{"name": fmt.Sprintf("intruder-%d", i), "title": "Intruder", "message": "hi", "dir": into}); !refused ||
			text != "dir is in another session's worktree" {
			t.Fatalf("a child of another session in %s got %q, %v", into, text, refused)
		}
	}
	for _, id := range []string{grandchild.SessionID, middle.SessionID, owner.SessionID, local} {
		c.call("session/destroy", map[string]string{"session_id": id})
	}
	if _, err := os.Stat(owner.Worktree); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("deleting the worktree session left its worktree: %v", err)
	}
}

// A create_session whose caller is deleted before it reaches the caller's
// goroutine is refused, since the caller is gone.
func TestCreateSessionByDeletedCaller(t *testing.T) {
	s := fakeServer(t, openStore(t), 2)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	parent := createFake(t, c, workspaceID, "first", nil)
	kid := attach(t, s, parent).child(map[string]string{"name": "kid", "title": "Kid", "message": "hi"})
	// The caller as handleMCP resolved it, before the deletion.
	s.mu.Lock()
	caller := s.sessions[kid.SessionID]
	s.mu.Unlock()
	c.call("session/destroy", map[string]string{"session_id": kid.SessionID})

	arguments, _ := json.Marshal(map[string]string{"name": "late", "title": "Late", "message": "hi"})
	var got error
	offered := s.toolsOf(caller)
	i := slices.IndexFunc(offered, func(t tool) bool { return t.name == "create_session" })
	caller.callTool(t.Context(), "", offered[i], arguments, "", func(_ string, err error) { got = err })
	if got == nil || got.Error() != "session not found" {
		t.Fatalf("create_session by a deleted caller returned %v", got)
	}
}

// An archived session cannot start a top-level session, and nothing is
// published for its call.
func TestCreateTopLevelSessionByArchivedCaller(t *testing.T) {
	s := fakeServer(t, openStore(t), 1)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	caller := createFake(t, c, workspaceID, "hi", nil)
	c.idle(caller)
	c.call("session/archive", map[string]string{"session_id": caller})

	if text, refused := attach(t, s, caller).tool("create_top_level_session", map[string]any{"title": "T", "message": "hi", "worktree": false}); !refused || text != "session is archived" {
		t.Fatalf("create_top_level_session by an archived caller returned %q, %v", text, refused)
	}
	// Read past any creation queued on the observer before the MCP refusal.
	c.call("workspace/list", struct{}{})
	if created := c.created(); len(created) != 1 || created[0].sessionID() != caller {
		t.Fatalf("an archived caller's session was published: %v", created)
	}
}

// lockedBuffer collects log output written from any goroutine.
type lockedBuffer struct {
	mu  sync.Mutex
	buf strings.Builder
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// sendGateAgent runs gate before each Send, and refuses the input with gate's
// error.
type sendGateAgent struct {
	agent.Agent
	gate func(agent.Input) error
}

func (a sendGateAgent) Send(input agent.Input) error {
	if err := a.gate(input); err != nil {
		return err
	}
	return a.Agent.Send(input)
}

// The launch and first message of a session another session starts, a child
// or a top-level session, hold up no request to another session. A child is
// published only once its agent holds its first message, and a shutdown
// during its launch or first Send refuses it and leaves no trace. A
// top-level session is published at admission, and a shutdown waits for its
// start and keeps it.
func TestStartHoldsUpNoOtherSession(t *testing.T) {
	tools := []struct {
		name      string
		arguments map[string]any
	}{
		{"create_session", map[string]any{"name": "late", "title": "Late", "message": "hi"}},
		{"create_session", map[string]any{"name": "isolated", "title": "Isolated", "message": "hi", "worktree": true}},
		{"create_top_level_session", map[string]any{"title": "Late", "message": "hi", "worktree": false}},
	}
	for _, tool := range tools {
		isolated := tool.arguments["worktree"] == true
		label := tool.name
		if isolated {
			label += "/worktree"
		}
		for _, gateSend := range []bool{false, true} {
			t.Run(label+"/"+map[bool]string{false: "start", true: "send"}[gateSend], func(t *testing.T) {
				var checkout string
				gated, release := make(chan struct{}), make(chan struct{})
				gate := func() {
					close(gated)
					<-release
				}
				start := func(o agent.Options) (agent.Agent, error) {
					if o.SessionID == "parent-session" {
						return fake.Start(o)
					}
					checkout = o.Workspace
					if !gateSend {
						gate()
					}
					a, err := fake.Start(o)
					if gateSend && err == nil {
						return sendGateAgent{a, func(agent.Input) error { gate(); return nil }}, nil
					}
					return a, err
				}
				st := openStore(t)
				dir := t.TempDir()
				if isolated {
					dir = gitRepo(t)
				}
				storeParked(t, st, dir, fakeSession("parent-session"))
				storeParked(t, st, t.TempDir(), fakeSession("unrelated-session"))
				s, err := newServer(st, fakeConfig(1), 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(s.Close)
				unblock := sync.OnceFunc(func() { close(release) })
				t.Cleanup(unblock)
				c := connect(t, s)
				parent, unrelated := "parent-session", "unrelated-session"
				fromParent := attach(t, s, parent)

				// A top-level session is published and answered at admission,
				// and starts on its own goroutine; a child is published once
				// its agent holds its first message.
				topLevel := tool.name == "create_top_level_session"
				if topLevel || isolated {
					c.call("session/configure", map[string]string{"session_id": parent, "permission_mode": "yolo"})
					fromParent, _ = activeCaller(t, s, c, parent)
				}
				creating := fromParent.send("tools/call", map[string]any{"name": tool.name, "arguments": tool.arguments})
				<-gated
				if isolated {
					if got := allListed(t, c); len(got) != 2 {
						t.Fatalf("listed unpublished child: %+v", got)
					}
					if r := c.request("workspace/create", map[string]string{"path": checkout}); r.Error == nil || r.Error.Message != "path is inside a session's worktree" {
						t.Fatalf("claimed starting checkout: %+v", r)
					}
					if text, refused := attach(t, s, unrelated).tool("create_session", map[string]string{"name": "claim", "title": "Claim", "message": "hi", "dir": checkout}); !refused || text != "dir is in another session's worktree" {
						t.Fatalf("claimed starting checkout: %s, %v", text, refused)
					}
				}
				c.call("session/get", map[string]string{"session_id": unrelated})
				c.call("harness/list", map[string]any{})
				if created := c.created(); len(created) != map[bool]int{false: 0, true: 1}[topLevel] {
					t.Fatalf("%s published %+v during its start", tool.name, created)
				}

				closed := make(chan struct{})
				go func() {
					s.Close()
					close(closed)
				}()
				for c.request("session/get", map[string]string{"session_id": unrelated}).Error == nil {
				}
				unblock()

				var result struct {
					Content []struct {
						Text string `json:"text"`
					} `json:"content"`
					IsError bool `json:"isError"`
				}
				json.Unmarshal(fromParent.response(creating).Result, &result)
				var started struct {
					SessionID string `json:"session_id"`
				}
				switch {
				case len(result.Content) != 1:
					t.Fatalf("%s returned %+v", tool.name, result)
				case topLevel && (result.IsError || json.Unmarshal([]byte(result.Content[0].Text), &started) != nil):
					t.Fatalf("%s returned %+v", tool.name, result)
				case !topLevel && (!result.IsError || result.Content[0].Text != "daemon is shutting down"):
					t.Fatalf("%s refused at publication returned %+v", tool.name, result)
				}
				<-closed
				if isolated && (exists(checkout) || len(oxBranches(t, dir)) != 0 || len(registered(t, dir)) != 1) {
					t.Fatal("shutdown left unpublished checkout or branch")
				}
				if created := c.created(); !topLevel && len(created) != 0 {
					t.Fatalf("a refused session was published: %+v", created)
				}

				c = connect(t, fakeServer(t, st, 1))
				var ids []string
				for _, entry := range allListed(t, c) {
					ids = append(ids, entry.SessionID)
				}
				want := []string{parent, unrelated}
				if topLevel {
					// Shutdown waits for the start, and the session remains.
					want = []string{parent, started.SessionID, unrelated}
				}
				if !slices.Equal(ids, want) {
					t.Fatalf("after a restart workspace/list listed %v, want %v", ids, want)
				}
			})
		}
	}
}

// A child whose agent refuses its first message is never published: the
// caller gets the error, clients hear nothing of it, nothing is stored, and
// the name stays free for a retry.
func TestRefusedFirstMessageLeavesNoChild(t *testing.T) {
	const parent = "parent-session"
	var refusedID, refusedDir string
	refused := false
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		if err != nil || o.SessionID == parent {
			return a, err
		}
		return sendGateAgent{a, func(agent.Input) error {
			if refused {
				return nil
			}
			refused, refusedID, refusedDir = true, o.SessionID, o.Workspace
			return errors.New("send input: broken pipe")
		}}, nil
	}
	st := openStore(t)
	dir := gitRepo(t)
	storeParked(t, st, dir, fakeSession(parent))
	s, err := newServer(st, fakeConfig(1), 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	c.call("session/configure", map[string]string{"session_id": parent, "permission_mode": "yolo"})
	fromParent, _ := activeCaller(t, s, c, parent)
	arguments := map[string]any{"name": "worker", "title": "Worker", "message": "hi", "worktree": true}

	if text, isError := fromParent.tool("create_session", arguments); !isError || text != "send input: broken pipe" {
		t.Fatalf("create_session with a refused first message returned %q, %v", text, isError)
	}
	listedIDs := func(c *client) []string {
		t.Helper()
		var ids []string
		for _, entry := range allListed(t, c) {
			ids = append(ids, entry.SessionID)
		}
		return ids
	}
	// workspace/list's response follows every notification queued before it.
	if ids := listedIDs(c); !slices.Equal(ids, []string{parent}) {
		t.Fatalf("after a refused child workspace/list listed %v", ids)
	}
	if created := c.created(); len(created) != 0 {
		t.Fatalf("a refused child was published: %+v", created)
	}
	if heard := c.received(refusedID); len(heard) != 0 {
		t.Fatalf("the client heard of the refused child: %+v", heard)
	}

	base, err := filepath.EvalSymlinks(s.worktrees)
	if err != nil || refusedDir != filepath.Join(base, refusedID) {
		t.Fatalf("the refused child started in %q, not a fresh checkout under %q (resolve error: %v)", refusedDir, base, err)
	}
	if len(registered(t, dir)) != 1 || len(oxBranches(t, dir)) != 0 || exists(refusedDir) {
		t.Fatal("failed handoff left a checkout or branch")
	}
	child := fromParent.child(arguments)
	t.Cleanup(func() { os.RemoveAll(child.Worktree) })

	s.Close()
	if ids := listedIDs(connect(t, fakeServer(t, st, 1))); len(ids) != 2 || slices.Contains(ids, refusedID) {
		t.Fatalf("after a restart workspace/list listed %v", ids)
	}
}

// The MCP handshake answers without a session; a tool call needs one.
func TestMCPHandshakeNeedsNoSession(t *testing.T) {
	s, err := newServer(openStore(t), &config.Config{}, 0, map[string]agent.Harness{}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	mcp := attach(t, s, "no-such-session")
	mcp.call("initialize", map[string]string{"protocolVersion": "2025-06-18"})
	mcp.call("ping", map[string]any{})
	mcp.call("tools/list", map[string]any{})
	response := mcp.request("tools/call", map[string]any{"name": "list_sessions"})
	if response.Error == nil || response.Error.Code != -32001 || response.Error.Message != "session not found" {
		t.Fatalf("tools/call without a session returned %+v", response)
	}
}

// An attached connection answers initialize with the client's protocol
// version, lists Ox's tools, returns the harness catalog from list_models, and
// refuses an unknown tool, a client method, and a tool call once oxd shuts
// down. A client connection cannot attach after its first request.
func TestMCPProtocol(t *testing.T) {
	st := openStore(t)
	storeParked(t, st, t.TempDir(), fakeSession("caller"))
	s := fakeServer(t, st, 0)
	mcp := attach(t, s, "caller")

	if r := mcp.request("initialize", map[string]any{}); r.Error == nil || r.Error.Code != -32602 {
		t.Fatalf("initialize without protocolVersion answered %s, %+v", r.Result, r.Error)
	}
	var init struct {
		ProtocolVersion string         `json:"protocolVersion"`
		Capabilities    map[string]any `json:"capabilities"`
		ServerInfo      struct {
			Name string `json:"name"`
		} `json:"serverInfo"`
	}
	result := mcp.call("initialize", map[string]any{"protocolVersion": "2025-06-18"})
	if json.Unmarshal(result, &init) != nil || init.ProtocolVersion != "2025-06-18" || init.Capabilities["tools"] == nil || init.ServerInfo.Name != "ox" {
		t.Fatalf("initialize returned %s", result)
	}

	var list struct {
		Tools []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			InputSchema struct {
				Type       string                                  `json:"type"`
				Required   []string                                `json:"required"`
				Properties map[string]struct{ Description string } `json:"properties"`
			} `json:"inputSchema"`
		} `json:"tools"`
	}
	result = mcp.call("tools/list", map[string]any{})
	// Each tool's required arguments, in any order.
	want := map[string][]string{
		"shell": {"command"}, "shell_process": {"action"},
		"list_models": nil, "list_sessions": nil, "notify_user": nil, "send_message": {"text", "to"}, "interrupt_session": {"session_id"}, "read_session": {"to"},
		"report_to_parent": {"text"}, "archive_session": {"session_id"}, "unarchive_session": {"session_id"}, "create_session": {"message", "name", "title"},
		"create_top_level_session": {"message", "title"},
	}
	got := map[string][]string{}
	if json.Unmarshal(result, &list) != nil {
		t.Fatalf("tools/list returned %s", result)
	}
	for _, tool := range list.Tools {
		if tool.InputSchema.Type != "object" {
			t.Fatalf("tools/list returned %s", result)
		}
		got[tool.Name] = slices.Sorted(slices.Values(tool.InputSchema.Required))
		if tool.Name == "create_session" || tool.Name == "create_top_level_session" {
			limit := fmt.Sprintf("%d characters", titleRunes)
			if title := tool.InputSchema.Properties["title"].Description; !strings.Contains(title, limit) {
				t.Errorf("%s title omits %q: %s", tool.Name, limit, title)
			}
			if tool.Name == "create_top_level_session" && !strings.Contains(tool.Description, limit) {
				t.Errorf("%s omits %q: %s", tool.Name, limit, tool.Description)
			}
		}
	}
	if !maps.EqualFunc(got, want, slices.Equal) {
		t.Fatalf("tools/list returned %s", result)
	}

	text, refused := mcp.tool("list_models", map[string]any{})
	var models, catalog any
	json.Unmarshal([]byte(text), &models)
	c := connect(t, s)
	json.Unmarshal(c.call("harness/list", map[string]any{}), &catalog)
	gotJSON, _ := json.Marshal(models)
	wantJSON, _ := json.Marshal(catalog)
	if refused || string(gotJSON) != string(wantJSON) {
		t.Fatalf("list_models returned %s, harness/list returned %s", text, wantJSON)
	}

	if r := mcp.request("tools/call", map[string]any{"name": "nope"}); r.Error == nil || r.Error.Code != -32602 {
		t.Fatalf("unknown tool answered %s, %+v", r.Result, r.Error)
	}
	if r := mcp.request("harness/list", map[string]any{}); r.Error == nil || r.Error.Code != -32601 {
		t.Fatalf("harness/list answered %s, %+v", r.Result, r.Error)
	}
	if r := c.request("mcp/attach", map[string]string{"session_id": "caller"}); r.Error == nil || r.Error.Code != -32601 {
		t.Fatalf("a client's late mcp/attach answered %s, %+v", r.Result, r.Error)
	}

	s.Close()
	if r := mcp.request("tools/call", map[string]any{"name": "list_models"}); r.Error == nil || r.Error.Code != -32000 || r.Error.Message != "daemon is shutting down" {
		t.Fatalf("tools/call during shutdown answered %s, %+v", r.Result, r.Error)
	}
}

type questionAgent struct {
	agent.Agent
	arguments string
	input     json.RawMessage
}

func (a *questionAgent) TakeAnswers(arguments json.RawMessage) (json.RawMessage, bool) {
	if string(arguments) != a.arguments || a.input == nil {
		return nil, false
	}
	input := a.input
	a.input = nil
	return input, true
}

func TestAskUserQuestionTool(t *testing.T) {
	const questions = `"questions":[{"question":"Color?","header":"Color","options":[{"label":"Red","description":"Warm"},{"label":"Blue","description":"Cool"}],"multiSelect":false}]`
	const arguments = `{` + questions + `}`
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return &questionAgent{a, arguments, json.RawMessage(`{` + questions + `,"answers":{"Color?":"Red"}}`)}, err
	}
	st := openStore(t)
	storeParked(t, st, t.TempDir(), fakeSession("caller"))
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"fake": {Start: start, OxQuestions: true}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	mcp, finish := activeCaller(t, s, connect(t, s), "caller")
	defer finish()
	var list struct {
		Tools []struct {
			Name        string
			InputSchema struct{ Required []string }
		}
	}
	if err := json.Unmarshal(mcp.call("tools/list", map[string]any{}), &list); err != nil {
		t.Fatal(err)
	}
	var required []string
	for _, tool := range list.Tools {
		if tool.Name == "AskUserQuestion" {
			required = tool.InputSchema.Required
		}
	}
	if !slices.Equal(required, []string{"questions"}) {
		t.Fatalf("AskUserQuestion required: %q", required)
	}
	const want = `Your questions have been answered: "Color?"="Red". You can now continue with these answers in mind.`
	if text, refused := mcp.tool("AskUserQuestion", json.RawMessage(arguments)); refused || text != want {
		t.Fatalf("first call: %q, refused %v", text, refused)
	}
	if text, refused := mcp.tool("AskUserQuestion", json.RawMessage(arguments)); !refused || text != "the user has not answered this question" {
		t.Errorf("second call: %q, refused %v", text, refused)
	}
}

func TestQuestionResult(t *testing.T) {
	const questions = `{"questions":[{"question":"Color?","options":[{"label":"Red"}]},{"question":"Sizes?","multiSelect":true,"options":[{"label":"S"},{"label":"M"}]}],"answers":`
	for _, tc := range []struct{ answers, want string }{
		{`{}`, "The user did not answer the questions."},
		{`{"Sizes?":"S, M","Color?":"Red"}`, `Your questions have been answered: "Color?"="Red", "Sizes?"="S, M". You can now continue with these answers in mind.`},
		{`{"Sizes?":"S, not sure"}`, `The user answered: "Sizes?"="S, not sure". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`},
	} {
		if got := questionResult(json.RawMessage(questions + tc.answers + `}`)); got != tc.want {
			t.Errorf("for %s got %q, want %q", tc.answers, got, tc.want)
		}
	}
}

// A session archives and unarchives its children with the sessions beneath
// them, and only its children. Other sessions cannot list an archived session
// or message it, and can read it.
func TestArchiveTools(t *testing.T) {
	s := fakeServer(t, openStore(t), 2)
	c := connect(t, s)
	a, k, g := createFamily(t, s, c, addWorkspace(t, c, t.TempDir()), nil)
	b := createFake(t, c, addWorkspace(t, c, t.TempDir()), "bystander", nil)
	c.idle(b)
	fromA, fromB := attach(t, s, a), attach(t, s, b)
	notified := func(method, id string) {
		t.Helper()
		c.next(func(m message) bool { return m.Method == method && m.sessionID() == id })
	}

	t.Log("archive_session refuses a family with a busy grandchild")
	attach(t, s, k).messageChild(g, "approve Bash {}")
	asked := c.update(g, "approval")
	if text, isError := fromA.tool("archive_session", map[string]string{"session_id": k}); !isError ||
		text != "the session or one beneath it is busy; archive it after its turn ends" {
		t.Fatalf("archive_session on a busy family returned %q, %v", text, isError)
	}
	for _, id := range []string{a, k, g} {
		for _, m := range c.received(id) {
			if m.Method == "session/archived" {
				t.Fatalf("a refused archive_session told clients %s was archived", id)
			}
		}
	}
	if got := archivedIn(t, c); got[a] || got[k] || got[g] {
		t.Fatalf("a refused archive_session archived %v", got)
	}
	c.call("session/approve", map[string]any{"session_id": g, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	reportsTaken(t, c, k, map[string]int{g: 1})
	reportsTaken(t, c, a, map[string]int{k: 1})

	t.Log("other sessions cannot list it, its parent cannot message it, and others can read it")
	c.call("session/archive", map[string]string{"session_id": a})
	for _, id := range []string{a, k, g} {
		notified("session/archived", id)
	}
	if text, _ := fromB.tool("list_sessions", map[string]any{}); text != "[]" {
		t.Fatalf("list_sessions listed archived sessions: %s", text)
	}
	if text, isError := fromA.tool("send_message", map[string]string{"to": k, "text": "hi"}); !isError || text != "session is archived" {
		t.Fatalf("send_message to an archived session returned %q, %v", text, isError)
	}
	if text, isError := fromB.tool("read_session", map[string]string{"to": a}); isError || !strings.Contains(text, "User: parent") || !strings.HasSuffix(text, "(parked)") {
		t.Fatalf("read_session on an archived session returned %q, %v", text, isError)
	}
	if text, isError := fromA.tool("create_session", map[string]string{"name": "late", "title": "Late", "message": "hi"}); !isError || text != "session is archived" {
		t.Fatalf("an archived session's create_session returned %q, %v", text, isError)
	}
	c.call("session/unarchive", map[string]string{"session_id": a})
	for _, id := range []string{a, k, g} {
		notified("session/unarchived", id)
	}

	t.Log("a session archives and unarchives its child with the sessions beneath it")
	if text, isError := fromA.tool("archive_session", map[string]string{"session_id": k}); isError || text != "Archived "+k+"." {
		t.Fatalf("archive_session returned %q, %v", text, isError)
	}
	notified("session/archived", k)
	notified("session/archived", g)
	if got := archivedIn(t, c); got[a] || !got[k] || !got[g] {
		t.Fatalf("archive_session on the child marked %v", got)
	}
	if text, isError := fromA.tool("unarchive_session", map[string]string{"session_id": k}); isError || text != "Unarchived "+k+"." {
		t.Fatalf("unarchive_session returned %q, %v", text, isError)
	}
	notified("session/unarchived", k)
	notified("session/unarchived", g)
	if got := archivedIn(t, c); got[a] || got[k] || got[g] {
		t.Fatalf("unarchive_session on the child marked %v", got)
	}

	t.Log("a session archives and interrupts only its children")
	for _, id := range []string{g, b, a} {
		for _, name := range []string{"archive_session", "unarchive_session", "interrupt_session"} {
			if text, isError := fromA.tool(name, map[string]string{"session_id": id}); !isError || text != "not a child of yours" {
				t.Fatalf("%s on %s returned %q, %v", name, id, text, isError)
			}
		}
	}
	for _, name := range []string{"archive_session", "unarchive_session", "interrupt_session"} {
		if text, isError := fromA.tool(name, map[string]string{"session_id": "nope"}); !isError || text != "session not found" {
			t.Fatalf("%s on an unknown session returned %q, %v", name, text, isError)
		}
		if text, isError := fromA.tool(name, map[string]string{"session_id": " "}); !isError || text != "session_id is required" {
			t.Fatalf("%s without a session returned %q, %v", name, text, isError)
		}
	}
	if got := archivedIn(t, c); got[a] || got[b] || got[g] {
		t.Fatalf("a refused archive_session marked %v", got)
	}

	t.Log("a session cannot archive a top-level session it started")
	text, refused := allowedCreation(t, s, c, a, map[string]any{"title": "Started", "message": "hi", "worktree": false})
	var made created
	if refused || json.Unmarshal([]byte(text), &made) != nil {
		t.Fatal(text)
	}
	started := made.SessionID
	c.idle(started)
	for _, name := range []string{"archive_session", "unarchive_session"} {
		if text, isError := fromA.tool(name, map[string]string{"session_id": started}); !isError || text != "not a child of yours" {
			t.Fatalf("%s on a started session returned %q, %v", name, text, isError)
		}
	}
	if got := archivedIn(t, c); got[started] {
		t.Fatalf("a refused archive_session archived the started session: %v", got)
	}
}

func TestCreateSessionApproval(t *testing.T) {
	const tool = "create_session"
	for _, mode := range []agent.PermissionMode{agent.Manual, agent.Auto, agent.YOLO} {
		t.Run(string(mode), func(t *testing.T) {
			for _, tc := range []struct {
				name, dir, want string
				outside         bool
			}{
				{"default", "", "$parent", false},
				{"relative child", "sub", "$parent/sub", false},
				{"absolute child", "$parent/sub", "$parent/sub", false},
				{"physical child", "$other/in", "$other/in", false},
				{"parent of caller", "..", "$parent/..", true},
				{"other directory", "$other", "$other", true},
				{"physical outside", "out", "$parent/out", true},
				{"new worktree", "", "", true},
			} {
				t.Run(tc.name, func(t *testing.T) {
					s, c, m, id, dir := shellFixture(t, string(mode))
					isolated := tc.name == "new worktree"
					if isolated {
						gitEnv(t)
						runGit(t, "-C", dir, "init", "-q", "-b", "main")
						runGit(t, "-C", dir, "commit", "--allow-empty", "-qm", "base")
					}
					other := t.TempDir()
					sub := filepath.Join(dir, "sub")
					if err := os.Mkdir(sub, 0o700); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(sub, filepath.Join(other, "in")); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(other, filepath.Join(dir, "out")); err != nil {
						t.Fatal(err)
					}
					paths := strings.NewReplacer("$parent", dir, "$other", other)
					want := paths.Replace(tc.want)
					args := map[string]any{"name": "child", "title": "Child", "message": "hi"}
					if isolated {
						args["worktree"] = true
					}
					checkPending := func() {
						t.Helper()
						ws, err := s.store.Workspaces()
						if err != nil || len(ws[0].Sessions) != 1 || exists(want) || len(oxBranches(t, dir)) != 0 || len(registered(t, dir)) != 1 {
							t.Fatal("worktree created before authorization")
						}
					}
					if tc.dir != "" {
						args["dir"] = paths.Replace(tc.dir)
					}
					call := func(deny bool) (string, bool) {
						t.Helper()
						r := m.send("tools/call", map[string]any{"name": tool, "arguments": args})
						if tc.outside && mode != agent.YOLO {
							u := c.update(id, agent.UpdateApproval)
							card := readLiveRequest(t, u)
							wantInput := maps.Clone(args)
							var got map[string]any
							if err := json.Unmarshal(card.Input, &got); err != nil {
								t.Fatal(err)
							}
							if isolated {
								want, _ = got["dir"].(string)
								if !filepath.IsAbs(want) {
									t.Fatalf("no absolute worktree destination: %v", got)
								}
								checkPending()
							}
							wantInput["dir"] = want
							if card.ToolName != "mcp__ox__"+tool || !maps.Equal(got, wantInput) {
								t.Fatalf("approval showed %s %s, want %v", card.ToolName, card.Input, wantInput)
							}
							if got := allListed(t, c); len(got) != 1 {
								t.Fatalf("listed before approval: %v", got)
							}
							var response agent.ApprovalResponse = agent.Allow{}
							if deny {
								response = agent.Deny{Message: "not now"}
							}
							c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": response})
						}
						return m.toolResult(tool, m.response(r).Result)
					}
					if tc.outside && mode != agent.YOLO {
						if text, refused := call(true); !refused || text != "the user denied this call: not now" {
							t.Fatalf("denied creation: %q, refused=%v", text, refused)
						}
						if got := allListed(t, c); len(got) != 1 {
							t.Fatalf("listed after denial: %v", got)
						}
						if isolated {
							checkPending()
						}
					}
					text, refused := call(false)
					var child childResult
					if err := json.Unmarshal([]byte(text), &child); err != nil || refused {
						t.Fatalf("creation: %q", text)
					}
					if isolated {
						base, err := filepath.EvalSymlinks(s.worktrees)
						if err != nil {
							t.Fatal(err)
						}
						root := filepath.Join(base, child.SessionID)
						t.Cleanup(func() { os.RemoveAll(root) })
						if mode == agent.YOLO {
							want = root
						}
						if root != want || child.Worktree != root || !exists(root) {
							t.Fatalf("worktree %+v, approved %q", child, want)
						}
					}
					if child.Directory != want || child.PermissionMode != mode {
						t.Fatalf("creation: %q, refused=%v; want directory %q and mode %q", text, refused, want, mode)
					}
					if got := listed(t, c, child.SessionID); got.Directory != want || got.Child == nil || got.Child.ParentID != id {
						t.Fatalf("listed child: %+v", got)
					}
					if tc.outside && mode == agent.Manual {
						if text, refused := m.tool(tool, args); !refused || text != `a child named "child" already exists` {
							t.Fatalf("duplicate child: %q, refused=%v", text, refused)
						}
						allListed(t, c)
					}
					if slices.ContainsFunc(c.updates(id), func(u agent.Update) bool { return u.Type == agent.UpdateApproval }) {
						t.Fatal("unexpected approval")
					}
				})
			}
		})
	}
	t.Run("filesystem root contains a child directory", func(t *testing.T) {
		s := fakeServer(t, openStore(t), 1)
		c := connect(t, s)
		id := createFake(t, c, addWorkspace(t, c, string(filepath.Separator)), "first", nil)
		child := attach(t, s, id).child(map[string]string{"name": "child", "title": "Child", "message": "hi", "dir": t.TempDir()})
		listed(t, c, child.SessionID)
		if slices.ContainsFunc(c.updates(id), func(u agent.Update) bool { return u.Type == agent.UpdateApproval }) {
			t.Fatal("unexpected approval")
		}
	})
	t.Run("destination changes during worktree preparation", func(t *testing.T) {
		s := worktreeServer(t, openStore(t), t.TempDir())
		c := connect(t, s)
		parent := worktreeSession(t, c, addWorkspace(t, c, gitRepo(t)))
		link := filepath.Join(parent.Directory, "target")
		if err := os.Symlink("sub", link); err != nil {
			t.Fatal(err)
		}
		open, waiting := gitGate(t, "--absolute-git-dir")
		m := attach(t, s, parent.SessionID)
		args := map[string]string{"name": "child", "title": "Child", "message": "hi", "dir": "target"}
		r := m.send("tools/call", map[string]any{"name": tool, "arguments": args})
		waiting(1)
		if err := os.Remove(link); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(t.TempDir(), link); err != nil {
			t.Fatal(err)
		}
		open()
		if text, refused := m.toolResult(tool, m.response(r).Result); !refused || text != "dir changed before child start" {
			t.Fatalf("changed destination: %q, refused=%v", text, refused)
		}
		if got := allListed(t, c); len(got) != 1 {
			t.Fatalf("listed after destination changed: %v", got)
		}
	})
	t.Run("destination changes while approval is pending", func(t *testing.T) {
		_, c, m, id, dir := shellFixture(t, "manual")
		link := filepath.Join(dir, "out")
		if err := os.Symlink(t.TempDir(), link); err != nil {
			t.Fatal(err)
		}
		args := map[string]string{"name": "child", "title": "Child", "message": "hi", "dir": "out"}
		r := m.send("tools/call", map[string]any{"name": tool, "arguments": args})
		u := c.update(id, agent.UpdateApproval)
		if err := os.Remove(link); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(t.TempDir(), link); err != nil {
			t.Fatal(err)
		}
		c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{}})
		if text, refused := m.toolResult(tool, m.response(r).Result); !refused || text != "dir changed before child start" {
			t.Fatalf("changed destination: %q, refused=%v", text, refused)
		}
		if got := allListed(t, c); len(got) != 1 {
			t.Fatalf("listed after destination changed: %v", got)
		}
	})
}

func TestCreateTopLevelApproval(t *testing.T) {
	const name = "create_top_level_session"
	const qualified = "mcp__ox__" + name
	args := map[string]any{"title": "Original", "message": "original message", "worktree": false}
	for _, tc := range []struct{ mode, answer string }{{"manual", "allow"}, {"auto", "allow"}, {"manual", "deny"}, {"auto", "deny"}, {"manual", "disconnect"}, {"yolo", "run"}} {
		t.Run(tc.mode+"/"+tc.answer, func(t *testing.T) {
			catalog := make(chan []string, 2)
			s, c, m, id, _ := shellFixtureWithAgent(t, tc.mode, func(o agent.Options) (agent.Agent, error) { catalog <- o.MCP.Tools; return fake.Start(o) })
			params := map[string]string{"session_id": id}
			var offered struct{ Tools []struct{ Name string } }
			if err := json.Unmarshal(m.call("tools/list", struct{}{}), &offered); err != nil {
				t.Fatal(err)
			}
			var names []string
			for _, tool := range offered.Tools {
				names = append(names, tool.Name)
			}
			if got := <-catalog; !slices.Equal(names, got) {
				t.Fatalf("offered %v, registered %v", names, got)
			}
			checkCount := func(want int) {
				t.Helper()
				if got := allListed(t, c); len(got) != want {
					t.Fatalf("listed %v, want %d sessions", got, want)
				}
				ws, err := s.store.Workspaces()
				if err != nil || len(ws) != 1 || len(ws[0].Sessions) != want {
					t.Fatalf("stored %v, %v; want %d sessions", ws, err, want)
				}
			}
			snap := func() agent.Snapshot {
				t.Helper()
				var ss agent.Snapshot
				if err := json.Unmarshal(c.call("session/get", params), &ss); err != nil {
					t.Fatal(err)
				}
				return ss
			}
			native := snap().Approvals[0]
			call := m.send("tools/call", map[string]any{"name": name, "arguments": args, "_meta": map[string]string{"tool_use_id": "provider-call"}})
			if tc.answer != "run" {
				u := c.update(id, agent.UpdateApproval)
				var card liveRequest
				if err := json.Unmarshal(u.Request, &card); err != nil || card.ToolUseID != "provider-call" || card.ToolName != qualified || string(card.Input) != shellJSON(args) || u.RequestID == "" || u.RequestID == card.ToolUseID {
					t.Fatalf("approval %s: %s", u.RequestID, u.Request)
				}
				ss := snap()
				if len(ss.Approvals) != 2 || !slices.ContainsFunc(ss.Approvals, func(a agent.Approval) bool { return a.RequestID == native.RequestID }) || !slices.ContainsFunc(ss.Approvals, func(a agent.Approval) bool {
					return a.RequestID == u.RequestID && string(a.Request) == string(u.Request)
				}) {
					t.Fatalf("snapshot %+v", ss)
				}
				checkCount(1)
				approval := map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{UpdatedInput: json.RawMessage(`{"title":"Changed","message":"changed","worktree":false}`)}}
				event := agent.UpdateApprovalAnswered
				if tc.answer == "disconnect" {
					m.conn.Close()
					event = agent.UpdateApprovalCancelled
				} else {
					if tc.answer == "deny" {
						approval["response"] = agent.Deny{Message: "not now"}
					}
					c.call("session/approve", approval)
				}
				if got := c.update(id, event); got.RequestID != u.RequestID {
					t.Fatalf("%s: %s", event, got.RequestID)
				}
				if r := c.request("session/approve", approval); r.Error == nil || r.Error.Code != approvalNotPending {
					t.Fatalf("late answer %+v", r)
				}
				if ss := snap(); len(ss.Approvals) != 1 || ss.Approvals[0].RequestID != native.RequestID {
					t.Fatal(ss)
				}
				if tc.answer == "disconnect" {
					checkCount(1)
					return
				}
			}
			text, refused := m.toolResult(name, m.response(call).Result)
			if tc.answer == "deny" {
				if !refused || !strings.Contains(text, "not now") {
					t.Fatal(text)
				}
				checkCount(1)
				return
			}
			var made created
			if refused || json.Unmarshal([]byte(text), &made) != nil {
				t.Fatal(text)
			}
			if u := c.update(made.SessionID, agent.UpdatePrompt); u.Text != "original message" || listed(t, c, made.SessionID).Label != "Original" {
				t.Fatalf("created with changed input: %+v", u)
			}
			checkCount(2)
			if slices.ContainsFunc(c.updates(id), func(u agent.Update) bool { return u.Type == agent.UpdateApproval }) {
				t.Fatal("extra approval")
			}
		})
	}
	t.Run("missing or non-object arguments", func(t *testing.T) {
		_, c, m, id, _ := shellFixture(t, "manual")
		for _, params := range []map[string]any{{"name": name}, {"name": name, "arguments": nil}, {"name": name, "arguments": []string{"wrong"}}} {
			if text, refused := m.toolResult(name, m.call("tools/call", params)); !refused || text != "invalid arguments" {
				t.Fatalf("%v: %q", params, text)
			}
		}
		if slices.ContainsFunc(c.updates(id), func(u agent.Update) bool { return u.Type == agent.UpdateApproval }) {
			t.Fatal("invalid arguments prompted")
		}
	})
	t.Run("stale or stopped run", func(t *testing.T) {
		s, c, m, id, _ := shellFixture(t, "yolo")
		if text, refused := attach(t, s, id).tool(name, args); !refused || !strings.Contains(text, "running harness") {
			t.Fatal(text)
		}
		c.call("session/interrupt", map[string]string{"session_id": id})
		if text, refused := m.tool(name, args); !refused || text != errPaused.Error() {
			t.Fatal(text)
		}
	})
}

// A session the user created starts a top-level session in a workspace, in a
// new worktree unless told otherwise, labeled with its title through
// restarts. The started session is not its child and reports to no one; the
// creator hears only of a dropped first message.
func TestCreateTopLevelSession(t *testing.T) {
	repo := gitRepo(t)
	other := gitRepo(t)
	plain := t.TempDir()
	worktrees := t.TempDir()
	cfg := &config.Config{
		Harnesses: map[string]config.Harness{
			"fake": {
				Models: []config.Model{{ID: "m"}, {ID: "n"}},
			},
			"broken": {
				Models: []config.Model{{ID: "m"}, {ID: "n"}},
			},
		},
		Titling: config.Titling{Harness: "fake", Model: "m"}, MaxChildDepth: 1,
	}
	harnesses := map[string]agent.Harness{
		"fake":   {Start: fake.Start, Ask: fake.Ask},
		"broken": {Start: func(agent.Options) (agent.Agent, error) { return nil, errors.New("no such harness binary") }},
	}
	st := openStore(t)
	serve := func() (*Server, *client) {
		t.Helper()
		s, err := open(st, cfg, 0, harnesses, MCP{}, worktrees, os.TempDir(), "", openrouter.NewMemory(""))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		return s, connect(t, s)
	}
	s, c := serve()
	inRepo, inOther := addWorkspace(t, c, repo), addWorkspace(t, c, other)
	addWorkspace(t, c, plain)
	creator := createFake(t, c, inRepo, "orchestrator", map[string]any{"permission_mode": "auto"})
	c.idle(creator)
	fromCreator := attach(t, s, creator)

	// create_top_level_session answers at admission; start also waits for
	// the session's agent to take its first message.
	admit := func(from string, arguments map[string]any) created {
		t.Helper()
		text, refused := allowedCreation(t, s, c, from, arguments)
		var started created
		if refused || json.Unmarshal([]byte(text), &started) != nil {
			t.Fatal(text)
		}
		return started
	}
	start := func(from string, arguments map[string]any) created {
		t.Helper()
		started := admit(from, arguments)
		c.update(started.SessionID, agent.UpdatePromptQueued)
		return started
	}

	t.Log("a workspace that is not a git repository refuses with git's reason and leaves nothing")
	if text, refused := allowedCreation(t, s, c, creator, map[string]any{"title": "T", "message": "hi", "workspace": plain}); !refused ||
		!strings.HasPrefix(text, "check repository: ") {
		t.Fatalf("a worktree of a plain folder returned %q, %v", text, refused)
	}
	nothingLeft(t, repo, worktrees)
	if created := c.created(); len(created) != 1 {
		t.Fatalf("the refused creation was published: %v", created)
	}

	t.Log("a harness that cannot launch leaves the session listed and parked, its message dropped and its creator told")
	var failedStart listedEntry
	for _, arguments := range []map[string]any{
		{"title": "T", "message": "hi", "harness": "broken", "model": "m"},
		{"title": "T", "message": "hi", "harness": "broken", "model": "m", "worktree": false},
	} {
		broken := admit(creator, arguments)
		if dropped := c.update(broken.SessionID, agent.UpdatePromptCancelled); dropped.From != creator || dropped.Text != "hi" {
			t.Fatalf("session %s dropped %+v", broken.SessionID, dropped)
		}
		if exited := c.update(broken.SessionID, agent.UpdateExited); exited.Error != "no such harness binary" {
			t.Fatalf("session %s exited with %q", broken.SessionID, exited.Error)
		}
		failedStart = listed(t, c, broken.SessionID)
		if failedStart.State != agent.StateParked || failedStart.SidebarRecency != failedStart.CreatedAt.UnixMicro() {
			t.Fatalf("session %s is listed %v", broken.SessionID, failedStart)
		}
		reportsTaken(t, c, creator, map[string]int{broken.SessionID: 1})
	}

	t.Log("by default the session runs in a new worktree, with the creator's permission mode, and hears from it first")
	first := start(creator, map[string]any{"title": " Fix the retry ", "message": "go fix", "model": "n"})
	if first.Worktree == "" || first.Directory != first.Worktree || !strings.HasPrefix(first.Worktree, mustEval(t, worktrees)) {
		t.Fatalf("create_top_level_session returned %+v", first)
	}
	if branches := oxBranches(t, repo); !slices.Contains(branches, worktreeBranch(first.Worktree)) {
		t.Fatalf("the worktree's branch is missing from %v", branches)
	}
	announced := c.next(func(m message) bool { return m.Method == "session/created" && m.sessionID() == first.SessionID })
	var published struct {
		sessionInfo
		WorkspaceID string `json:"workspace_id"`
	}
	json.Unmarshal(announced.Params, &published)
	if published.Worktree != first.Worktree || published.Child != nil || published.Label != "Fix the retry" || published.WorkspaceID != inRepo || published.SidebarRecency != published.CreatedAt.UnixMicro() {
		t.Fatalf("session/created carried %s", announced.Params)
	}
	if starter := listed(t, c, creator); published.SidebarRecency <= starter.SidebarRecency {
		t.Fatalf("new top-level session ranks %d, behind its starter at %d", published.SidebarRecency, starter.SidebarRecency)
	}
	var got struct {
		agent.Settings
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": first.SessionID}), &got)
	if got.Model != "n" || got.PermissionMode != agent.Auto {
		t.Fatalf("the started session runs with %+v", got.Settings)
	}
	if len(got.History) == 0 || got.History[0].Type != agent.UpdatePrompt || got.History[0].From != creator ||
		got.History[0].FromLabel != "orchestrator" || got.History[0].Text != "go fix" {
		t.Fatalf("the started session's history starts with %+v", got.History)
	}
	if echoed := c.update(first.SessionID, agent.UpdateResult).Result.Text; !strings.Contains(echoed, "not the user") || !strings.Contains(echoed, "transcript") {
		t.Fatalf("the first message did not say the replies stay in the session: %q", echoed)
	}

	if recency := listed(t, c, first.SessionID).SidebarRecency; recency != published.SidebarRecency {
		t.Fatalf("first agent message moved recency from %d to %d", published.SidebarRecency, recency)
	}

	t.Log("the started session is not the creator's child: the creator cannot message or archive it")
	for _, call := range []struct {
		name      string
		arguments map[string]string
	}{
		{"send_message", map[string]string{"to": first.SessionID, "text": "hi"}},
		{"archive_session", map[string]string{"session_id": first.SessionID}},
		{"unarchive_session", map[string]string{"session_id": first.SessionID}},
	} {
		if text, refused := fromCreator.tool(call.name, call.arguments); !refused || text != "not a child of yours" {
			t.Fatalf("%s to the started session returned %q, %v", call.name, text, refused)
		}
	}

	t.Log("worktree false runs it in the workspace directory")
	if local := start(creator, map[string]any{"title": "Local", "message": "hi", "worktree": false}); local.Directory != repo || local.Worktree != "" {
		t.Fatalf("a session without a worktree got %+v", local)
	}

	t.Log("workspace names another workspace by its path or a symlink to it")
	if there := start(creator, map[string]any{"title": "There", "message": "hi"}); there.Worktree == "" {
		t.Fatalf("a session in the creator's workspace got %+v", there)
	}
	elsewhere := start(creator, map[string]any{"title": "Elsewhere", "message": "hi", "workspace": other})
	if w := listed(t, c, elsewhere.SessionID).WorkspaceID; w != inOther || elsewhere.Worktree == "" {
		t.Fatalf("a session in the other workspace got %+v in %s", elsewhere, w)
	}
	if registered := registered(t, other); !slices.Contains(registered, elsewhere.Worktree) {
		t.Fatalf("the other repository registers %v", registered)
	}
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(other, link); err != nil {
		t.Fatal(err)
	}
	linked := start(creator, map[string]any{"title": "Linked", "message": "hi", "workspace": link, "worktree": false})
	if w := listed(t, c, linked.SessionID).WorkspaceID; w != inOther || linked.Directory != other {
		t.Fatalf("a session through a symlink got %+v in %s", linked, w)
	}

	t.Log("refusals")
	kid := fromCreator.child(map[string]string{"name": "kid", "title": "Kid", "message": "hi"}).SessionID
	if text, refused := allowedCreation(t, s, c, kid, map[string]any{"title": "T", "message": "hi"}); !refused ||
		text != "a child session cannot start top-level sessions" {
		t.Fatalf("create_top_level_session from a child returned %q, %v", text, refused)
	}
	// The child's first reply can be queued on the creator before its next prompt.
	reportsTaken(t, c, creator, map[string]int{kid: 1})
	for _, refusal := range []struct {
		arguments map[string]any
		want      string
	}{
		{map[string]any{"title": "T", "message": "hi", "workspace": t.TempDir()}, "workspace must be the path of an Ox workspace"},
		{map[string]any{"title": "T", "message": "hi", "workspace": "relative"}, "workspace must be the path of an Ox workspace"},
		{map[string]any{"title": "T", "message": "hi", "model": "x"}, `model "x" is not configured`},
		{map[string]any{"title": "T", "message": " "}, "message is required"},
		{map[string]any{"title": "two\nlines", "message": "hi"}, "title must be one line of 1 to 48 characters"},
		{map[string]any{"message": "hi"}, "title must be one line of 1 to 48 characters"},
	} {
		if text, refused := allowedCreation(t, s, c, creator, refusal.arguments); !refused || text != refusal.want {
			t.Fatalf("create_top_level_session %v returned %q, %v, not the refusal %q", refusal.arguments, text, refused, refusal.want)
		}
	}
	t.Log("a prompt from the user keeps the started session's label")
	c.idle(first.SessionID)
	c.call("session/send", map[string]string{"session_id": first.SessionID, "text": "from the user"})
	replied := func(c *client, id, text string) {
		t.Helper()
		for c.update(id, agent.UpdateResult).Result.Text != text {
		}
	}
	replied(c, first.SessionID, "You said: from the user")
	for _, m := range c.received(first.SessionID) {
		if m.Method == "session/labeled" {
			t.Fatalf("a prompt relabeled the started session: %s", m.Params)
		}
	}
	prompted := listed(t, c, first.SessionID)
	if prompted.Label != "Fix the retry" || prompted.SidebarRecency <= published.SidebarRecency {
		t.Fatalf("after a direct prompt the started session is listed %v", prompted)
	}

	t.Log("a started session can start a top-level session of its own")
	start(first.SessionID, map[string]any{"title": "Grandchild", "message": "hi", "worktree": false})

	t.Log("after a restart the started session keeps its title and sidebar recency")
	beforeRestart := listed(t, c, first.SessionID).SidebarRecency
	s.Close()
	s, c = serve()
	if got := listed(t, c, failedStart.SessionID).SidebarRecency; got != failedStart.SidebarRecency {
		t.Fatalf("restart moved never-prompted session from %d to %d", failedStart.SidebarRecency, got)
	}
	if entry := listed(t, c, first.SessionID); entry.Label != "Fix the retry" || entry.Worktree != first.Worktree || entry.SidebarRecency != beforeRestart {
		t.Fatalf("after a restart the started session is listed %v", entry)
	}

	t.Log("a started session's turn reports to no one: the creator's child's report arrives alone")
	// The creator cannot take reports during this wait or while stopped.
	c.call("session/send", map[string]string{"session_id": creator, "text": "wait 60000"})
	c.update(creator, agent.UpdatePrompt)
	c.call("session/send", map[string]string{"session_id": first.SessionID, "text": "short"})
	c.idle(first.SessionID)
	attach(t, s, creator).messageChild(kid, "short")
	c.idle(kid)
	c.call("session/interrupt", map[string]string{"session_id": creator})
	c.call("session/resume", map[string]string{"session_id": creator})
	reportsTaken(t, c, creator, map[string]int{kid: 1})
}

// mustEval is path with its symlinks resolved.
func mustEval(t *testing.T, path string) string {
	t.Helper()
	physical, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return physical
}

// Every tool the session instructions name is one of Ox's tools.
func TestSessionInstructionsNameOxTools(t *testing.T) {
	named := regexp.MustCompile("`([a-z_]+)`").FindAllStringSubmatch(sessionInstructions, -1)
	if len(named) == 0 {
		t.Fatal("the session instructions name no tool")
	}
	for _, m := range named {
		if m[1] == mcpServerName {
			continue
		}
		if !slices.ContainsFunc(tools, func(t tool) bool { return t.name == m[1] }) {
			t.Errorf("the session instructions name %q, which is not one of Ox's tools", m[1])
		}
	}
}
