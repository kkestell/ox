package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/store"
)

// fixtures is the directory of the client fixtures, which TestFixtures writes.
const fixtures = "testdata/fixtures"

var updateFixtures = flag.Bool("update", false, "rewrite the client fixtures from what oxd serves")

// TestFixtures drives oxd with the fake harness through what a client
// decodes, and fails when what oxd serves differs from the fixtures. With
// -update, it rewrites them. The fixtures name each session by its role and
// number the other IDs, put the workspace at /tmp/oxfixture, give every update
// one time, and give each creation a time one second after the one before.
//
// stream.jsonl is what a client receives while a session runs turns, is
// labeled, read, and pinned, and others are created, archived, and destroyed;
// create.jsonl is the reply to that session's session/create, and list.jsonl,
// get.jsonl, and harness.jsonl are the replies to workspace/list, its
// session/get, and harness/list after the stream.
// approvals.jsonl holds a shell call's approval and its answer, a question's
// approval, and session/get while that question waits. configured.jsonl is a
// permission mode change and its reversal, then an effort change pending and
// applied. tools.jsonl is the reply to the MCP server's tools/list.
func TestFixtures(t *testing.T) {
	workspace, worktree := gitRepo(t), t.TempDir()
	runGit(t, "-C", workspace, "worktree", "add", "-b", "ox/top", worktree)
	// A top-level session with a child and a grandchild in its worktree,
	// stored parked, since a child's reports run its parent's turns at times
	// of their own.
	stored := []*store.Session{
		{ID: "top", Title: "Release Plan", Worktree: worktree, Directory: worktree},
		{ID: "child", Directory: worktree, Child: &store.Child{ParentID: "top", Name: "child", Title: "Child"}},
		{ID: "grandchild", Directory: worktree, Child: &store.Child{ParentID: "child", Name: "grandchild", Title: "Grandchild"}},
	}
	st := openStore(t)
	// Each creation has a time of its own, which the fixtures order.
	start := time.Now().Add(-time.Minute)
	workspaceID := newID()
	if err := st.AddWorkspace(&store.Workspace{ID: workspaceID, Path: workspace, CreatedAt: start}); err != nil {
		t.Fatal(err)
	}
	for i, sess := range stored {
		sess.Harness, sess.Model, sess.Effort, sess.PermissionMode = "claude", "claude-opus-5-5", "high", agent.Manual
		sess.CreatedAt = start.Add(time.Duration(i+1) * time.Second)
		if err := st.AddSession(workspaceID, sess); err != nil {
			t.Fatal(err)
		}
	}
	titles := make(chan string)
	models := []config.Model{
		{ID: "claude-opus-5-5", Name: "Opus 5.5", Efforts: options("low", "medium", "high", "xhigh", "max")},
		{ID: "claude-sonnet-5-5", Name: "Sonnet 5.5", Efforts: options("low", "medium", "high", "xhigh", "max")},
		{ID: "claude-haiku-5-5", Name: "Haiku 5.5", Efforts: options("low", "medium", "high", "max")},
	}
	cfg := &config.Config{
		Harnesses: map[string]config.Harness{
			"claude": {Models: models},
			"pi":     {Models: models[2:]},
			"ur": {Models: []config.Model{
				{ID: "deepseek/deepseek-v4", Name: "DeepSeek V4", Efforts: options("low", "high")},
				{ID: "moonshotai/kimi-k3", Name: "Kimi K3", Efforts: options()},
				{ID: "z-ai/glm-5", Name: "GLM 5", Efforts: options("high")},
			}},
		},
		Defaults: config.Defaults{Harness: "claude", Model: "claude-haiku-5-5", Effort: "low", PermissionMode: agent.Manual},
		Titling:  config.Titling{Harness: "titler"},
	}
	// The titler answers with the title the test gives it, so each label
	// arrives at the point in the stream the test chooses.
	titler := func(ctx context.Context, model, effort, instructions, text string) (string, error) {
		select {
		case title := <-titles:
			return title, nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	harnesses := map[string]agent.Harness{
		"claude": {Start: fake.Start, Skills: true}, "pi": {Start: fake.Start, Skills: true}, "ur": {Start: fake.Start}, "titler": {Ask: titler},
	}
	s, err := open(st, cfg, time.Hour, harnesses, MCP{}, t.TempDir(), "", openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := newTape(t, s)
	names := map[string]string{"top": "top", "child": "child", "grandchild": "grandchild"}
	// create returns the session's ID and the reply to session/create.
	create := func(name string, params map[string]any) (string, []byte) {
		t.Helper()
		reply := c.call("session/create", params)
		var created struct {
			SessionID string `json:"session_id"`
		}
		json.Unmarshal(result(t, reply), &created)
		names[created.SessionID] = name
		c.await("session/created", created.SessionID, nil)
		return created.SessionID, reply
	}
	idle := func(id string) {
		t.Helper()
		c.await("session/update", id, func(p map[string]any) bool { return p["type"] == "state" && p["state"] == "idle" })
	}
	title := func(id, label string) {
		t.Helper()
		titles <- label
		c.await("session/labeled", id, func(p map[string]any) bool { return p["label"] == label })
	}
	markRead := func(id string) {
		t.Helper()
		unread := c.latest("session/unread", id)["unread"]
		c.call("session/mark_read", map[string]any{"session_id": id, "through": unread})
		c.await("session/read", id, nil)
	}
	settings := func(harness, model, effort, mode, text string) map[string]any {
		return map[string]any{"workspace_id": workspaceID, "harness": harness, "model": model, "effort": effort, "permission_mode": mode, "text": text}
	}

	c.call("session/send", map[string]string{"session_id": "top", "text": "Plan the release."})
	idle("top")
	markRead("top")
	setup := c.cut()

	pinned, pinnedCreated := create("pinned", settings("claude", "claude-haiku-5-5", "max", "auto", "think List the files, then format a sample."))
	idle(pinned)
	title(pinned, "List and Format a Sample")
	for _, text := range []string{"read image", "usage 9 10", "context 50000 200000"} {
		c.call("session/send", map[string]string{"session_id": pinned, "text": text})
		idle(pinned)
	}
	markRead(pinned)
	c.call("session/pin", map[string]string{"session_id": pinned})
	c.await("session/pinned", pinned, nil)
	archived, _ := create("archived", settings("pi", "claude-haiku-5-5", "low", "yolo", "Tidy the notes."))
	idle(archived)
	title(archived, "Tidy Notes")
	c.call("session/archive", map[string]any{"session_id": archived})
	c.await("session/archived", archived, nil)
	destroyed, _ := create("destroyed", settings("ur", "z-ai/glm-5", "high", "manual", "Try something."))
	idle(destroyed)
	title(destroyed, "Experiment")
	c.call("session/destroy", map[string]string{"session_id": destroyed})
	c.await("session/destroyed", destroyed, nil)
	written := map[string][][]byte{"stream.jsonl": c.cut(), "setup": setup}
	written["create.jsonl"] = [][]byte{pinnedCreated}
	written["list.jsonl"] = [][]byte{c.call("workspace/list", map[string]any{})}
	written["get.jsonl"] = [][]byte{c.call("session/get", map[string]string{"session_id": pinned})}
	written["harness.jsonl"] = [][]byte{c.call("harness/list", map[string]any{})}

	c.call("session/configure", map[string]string{"session_id": pinned, "permission_mode": "manual"})
	c.call("session/configure", map[string]string{"session_id": pinned, "permission_mode": "auto"})
	c.await("session/configured", pinned, func(p map[string]any) bool { return p["permission_mode"] == "auto" })
	c.call("session/configure", map[string]string{"session_id": pinned, "effort": "high"})
	c.await("session/configured", pinned, func(p map[string]any) bool { return p["effort"] == "high" })
	written["configured.jsonl"] = c.only("session/configured")

	asker, _ := create("asker", settings("claude", "claude-sonnet-5-5", "low", "manual", `approve Bash {"command":"echo hi","big":12345678901234567890}`))
	approval := c.await("session/update", asker, func(p map[string]any) bool { return p["type"] == "approval" })
	c.call("session/approve", map[string]any{"session_id": asker, "request_id": approval["request_id"], "response": map[string]string{"behavior": "allow"}})
	c.await("session/update", asker, func(p map[string]any) bool { return p["type"] == "approval_answered" })
	idle(asker)
	title(asker, "Say Hi")
	question := `{"questions":[` +
		`{"question":"Which database?","header":"Database","multiSelect":false,"options":[{"label":"SQLite","description":"Embedded","preview":"` + "```sql\\nSELECT 1;\\n```" + `"},{"label":"Postgres","description":"Server"}]},` +
		`{"question":"Which extras?","header":"Extras","multiSelect":true,"options":[{"label":"Cache"},{"label":"Search"}]}]}`
	c.call("session/send", map[string]string{"session_id": asker, "text": "approve AskUserQuestion " + question})
	c.await("session/update", asker, func(p map[string]any) bool { return p["type"] == "approval" })
	written["approvals.jsonl"] = append(c.only("session/update", "approval", "approval_answered"), c.call("session/get", map[string]string{"session_id": asker}))

	mcp := newTape(t, s)
	mcp.call("mcp/attach", map[string]string{"session_id": "top"})
	written["tools.jsonl"] = [][]byte{mcp.call("tools/list", map[string]any{})}

	n := normalizer{names: names, paths: map[string]string{workspace: "/tmp/oxfixture", worktree: "/tmp/oxfixture-worktree"}}
	// The IDs are numbered in the order the files show them first.
	files := []string{"stream.jsonl", "create.jsonl", "list.jsonl", "get.jsonl", "harness.jsonl", "configured.jsonl", "approvals.jsonl", "tools.jsonl"}
	// The listing also has the time of top's prompt, taken before the stream.
	n.collect(t, append(files, "setup"), written)
	for _, name := range files {
		got := n.apply(written[name])
		path := filepath.Join(fixtures, name)
		if *updateFixtures {
			if err := os.WriteFile(path, got, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if line, differs := firstDifference(got, want); differs {
			t.Errorf("oxd's %s differs from %s at line %d; make update-fixtures rewrites it", name, path, line)
		}
	}
}

// effortNames are the names of the effort levels options lists.
var effortNames = map[string]string{"low": "Low", "medium": "Medium", "high": "High", "xhigh": "XHigh", "max": "Max"}

// options lists the effort levels ids, empty as a loaded configuration's are
// when there are none.
func options(ids ...string) []config.Option {
	list := []config.Option{}
	for _, id := range ids {
		list = append(list, config.Option{ID: id, Name: effortNames[id]})
	}
	return list
}

func result(t *testing.T, line []byte) json.RawMessage {
	t.Helper()
	var reply struct {
		Result json.RawMessage `json:"result"`
	}
	json.Unmarshal(line, &reply)
	return reply.Result
}

// firstDifference is the number of the first line where got and want differ.
func firstDifference(got, want []byte) (int, bool) {
	if bytes.Equal(got, want) {
		return 0, false
	}
	gotLines, wantLines := bytes.Split(got, []byte("\n")), bytes.Split(want, []byte("\n"))
	for i := range min(len(gotLines), len(wantLines)) {
		if !bytes.Equal(gotLines[i], wantLines[i]) {
			return i + 1, true
		}
	}
	return min(len(gotLines), len(wantLines)) + 1, true
}

// tape is a client connection that keeps every line oxd writes as written:
// the notifications since the last cut, in order, and each reply.
type tape struct {
	t      *testing.T
	conn   net.Conn
	lines  chan []byte
	nextID int
	notes  [][]byte
	waited int // how many of notes an await has passed
}

func newTape(t *testing.T, s *Server) *tape {
	t.Helper()
	clientSide := connectedPipe(t, s)
	p := &tape{t: t, conn: clientSide, lines: make(chan []byte, 1024)}
	go func() {
		scanner := bufio.NewScanner(clientSide)
		scanner.Buffer(nil, 64<<20)
		for scanner.Scan() {
			p.lines <- bytes.Clone(scanner.Bytes())
		}
		close(p.lines)
	}()
	t.Cleanup(func() { clientSide.Close() })
	return p
}

// read returns the next line, keeping it in notes when it is a notification.
func (p *tape) read() []byte {
	p.t.Helper()
	select {
	case line, ok := <-p.lines:
		if !ok {
			p.t.Fatal("connection closed")
		}
		if m := parse(p.t, line); m.Method != "" {
			p.notes = append(p.notes, line)
		}
		return line
	case <-expiry(p.t):
		p.t.Fatal("no line before the test's deadline")
	}
	return nil
}

type line struct {
	ID     int            `json:"id"`
	Method string         `json:"method"`
	Params map[string]any `json:"params"`
}

func parse(t *testing.T, raw []byte) line {
	t.Helper()
	var m line
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return m
}

// call sends a request and returns its reply, which must succeed.
func (p *tape) call(method string, params any) []byte {
	p.t.Helper()
	p.nextID++
	request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": p.nextID, "method": method, "params": params})
	if _, err := p.conn.Write(append(request, '\n')); err != nil {
		p.t.Fatal(err)
	}
	for {
		raw := p.read()
		if m := parse(p.t, raw); m.Method == "" && m.ID == p.nextID {
			if bytes.Contains(raw, []byte(`"error":`)) {
				p.t.Fatalf("%s: %s", method, raw)
			}
			return raw
		}
	}
}

// await returns the params of the first notification after the last one an
// await returned that is of method, for sessionID or any session when empty,
// and whose params match, reading until it arrives.
func (p *tape) await(method, sessionID string, matches func(map[string]any) bool) map[string]any {
	p.t.Helper()
	for {
		for ; p.waited < len(p.notes); p.waited++ {
			m := parse(p.t, p.notes[p.waited])
			if m.Method == method && (sessionID == "" || m.Params["session_id"] == sessionID) && (matches == nil || matches(m.Params)) {
				p.waited++
				return m.Params
			}
		}
		p.read()
	}
}

// latest returns the params of the latest notification of method for
// sessionID.
func (p *tape) latest(method, sessionID string) map[string]any {
	p.t.Helper()
	for _, note := range slices.Backward(p.notes) {
		if m := parse(p.t, note); m.Method == method && m.Params["session_id"] == sessionID {
			return m.Params
		}
	}
	p.t.Fatalf("no %s for %s", method, sessionID)
	return nil
}

// cut returns the notifications since the last cut.
func (p *tape) cut() [][]byte {
	notes := p.notes
	p.notes, p.waited = nil, 0
	return notes
}

// only cuts the notifications, keeping those of method, and of an update
// type in types for session/update.
func (p *tape) only(method string, types ...string) [][]byte {
	var kept [][]byte
	for _, line := range p.cut() {
		var m struct {
			Method string `json:"method"`
			Params struct {
				Type string `json:"type"`
			} `json:"params"`
		}
		json.Unmarshal(line, &m)
		if m.Method == method && (len(types) == 0 || slices.Contains(types, m.Params.Type)) {
			kept = append(kept, line)
		}
	}
	return kept
}

// normalizer rewrites what oxd wrote so that it does not change from run to
// run: the IDs it and the fake make, its times, and the test's directories.
type normalizer struct {
	names     map[string]string // each session's ID and its role, which a stored session's ID is
	paths     map[string]string // each directory and the path the fixtures show
	numbered  map[string]string
	count     map[string]int
	times     []string // the update times, in order
	creations []string // the creation times, in order
}

// idKinds are the fields that hold an ID, and the name each ID's number
// follows.
var idKinds = map[string]string{
	"workspace_id": "workspace", "message_id": "message", "request_id": "request", "tool_use_id": "tool", "images": "image",
}

// collect finds the IDs and times in every file's lines, in order.
func (n *normalizer) collect(t *testing.T, files []string, written map[string][][]byte) {
	t.Helper()
	n.numbered, n.count = map[string]string{}, map[string]int{}
	for _, name := range files {
		for _, line := range written[name] {
			decoder := json.NewDecoder(bytes.NewReader(line))
			decoder.UseNumber()
			var v any
			if err := decoder.Decode(&v); err != nil {
				t.Fatal(err)
			}
			n.walk(t, "", v)
		}
	}
	slices.SortFunc(n.creations, func(a, b string) int {
		at, _ := time.Parse(time.RFC3339Nano, a)
		bt, _ := time.Parse(time.RFC3339Nano, b)
		return at.Compare(bt)
	})
	n.creations = slices.Compact(n.creations)
}

func (n *normalizer) walk(t *testing.T, key string, v any) {
	t.Helper()
	switch v := v.(type) {
	case map[string]any:
		for _, k := range slices.Sorted(func(yield func(string) bool) {
			for k := range v {
				if !yield(k) {
					return
				}
			}
		}) {
			n.walk(t, k, v[k])
		}
	case []any:
		for _, e := range v {
			n.walk(t, key, e)
		}
	case string:
		switch key {
		case "session_id", "parent_id":
			if n.names[v] == "" {
				t.Fatalf("session %s has no name", v)
			}
		case "time", "turn_started_at":
			n.times = append(n.times, v)
		case "created_at":
			n.creations = append(n.creations, v)
		default:
			if kind := idKinds[key]; kind != "" && n.numbered[v] == "" {
				n.count[kind]++
				n.numbered[v] = fmt.Sprintf("%s%d", kind, n.count[kind])
			}
		}
	}
}

// apply rewrites lines, each ending in a newline.
func (n *normalizer) apply(lines [][]byte) []byte {
	var pairs []string
	for dir, shown := range n.paths {
		resolved, _ := filepath.EvalSymlinks(dir)
		pairs = append(pairs, resolved, shown, dir, shown)
	}
	for id, name := range n.names {
		// A session without a title is labeled with the start of its ID.
		if id != name {
			pairs = append(pairs, id, name, `"label":"`+id[:8]+`"`, `"label":"`+name+`"`)
		}
	}
	for id, name := range n.numbered {
		pairs = append(pairs, id, name)
	}
	replaceTime := func(at string, shown time.Time) {
		actual, _ := time.Parse(time.RFC3339Nano, at)
		pairs = append(pairs, `"`+at+`"`, `"`+shown.Format(time.RFC3339Nano)+`"`,
			fmt.Sprintf(`"sidebar_recency":%d`, actual.UnixMicro()), fmt.Sprintf(`"sidebar_recency":%d`, shown.UnixMicro()))
	}
	zone := time.FixedZone("", -6*60*60)
	update := time.Date(2026, 12, 1, 9, 0, 0, 500_000_000, zone)
	for _, at := range n.times {
		replaceTime(at, update)
	}
	start := time.Date(2026, 12, 1, 8, 0, 0, 250_000_000, zone)
	for i, at := range n.creations {
		replaceTime(at, start.Add(time.Duration(i)*time.Second))
	}
	// Longer strings first, so a resolved path is replaced whole.
	pairs = sortPairs(pairs)
	replacer := strings.NewReplacer(pairs...)
	var out bytes.Buffer
	for _, line := range lines {
		out.WriteString(replacer.Replace(string(line)))
		out.WriteByte('\n')
	}
	return out.Bytes()
}

// sortPairs orders old and new string pairs by the old string, longest first.
func sortPairs(pairs []string) []string {
	type pair struct{ old, new string }
	var list []pair
	for i := 0; i < len(pairs); i += 2 {
		list = append(list, pair{pairs[i], pairs[i+1]})
	}
	slices.SortFunc(list, func(a, b pair) int {
		if len(a.old) != len(b.old) {
			return len(b.old) - len(a.old)
		}
		return strings.Compare(a.old, b.old)
	})
	var sorted []string
	for _, p := range list {
		sorted = append(sorted, p.old, p.new)
	}
	return sorted
}
