package server

import (
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/store"
)

// newServer builds a server with open, parking after parkAfter, with the
// system's temporary directory for shell output. A configuration that names no
// titling harness titles sessions with a titler harness that echoes the
// prompt.
func newServer(st *store.Store, cfg *config.Config, parkAfter time.Duration, harnesses map[string]agent.Harness, mcp MCP) (*Server, error) {
	if cfg.Titling.Harness == "" {
		titled := *cfg
		titled.Titling.Harness = "titler"
		cfg = &titled
		harnesses = maps.Clone(harnesses)
		if harnesses == nil {
			harnesses = map[string]agent.Harness{}
		}
		harnesses["titler"] = agent.Harness{Ask: fake.Ask}
	}
	return open(st, cfg, parkAfter, harnesses, mcp, os.TempDir(), "", openrouter.NewMemory(""))
}

// fakeConfig offers the fake harness's model m and allows children down to
// depth.
func fakeConfig(depth int) *config.Config {
	return &config.Config{Harnesses: map[string]config.Harness{"fake": {Models: []config.Model{{ID: "m"}}}}, MaxChildDepth: depth}
}

// fakeServer serves st with the fake harness, configured by fakeConfig, and
// never parks.
func fakeServer(t *testing.T, st *store.Store, depth int) *Server {
	t.Helper()
	s, err := newServer(st, fakeConfig(depth), 0, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

type message struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *jsonrpc.Error  `json:"error"`
}

func (m message) sessionID() string {
	var params struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(m.Params, &params)
	return params.SessionID
}

type client struct {
	t        *testing.T
	conn     net.Conn
	messages chan message
	expired  <-chan time.Time
	backlog  []message // read but not yet matched, oldest first
	nextID   int
}

func connect(t *testing.T, s *Server) *client {
	t.Helper()
	return newClient(t, connectedPipe(t, s))
}

func connectedPipe(t *testing.T, s *Server) net.Conn {
	t.Helper()
	serverSide, clientSide := net.Pipe()
	go s.serveConn(serverSide)
	// A pipe write returns only after the server reads, which it does after
	// registering for broadcasts. JSON whitespace leaves the first request
	// available for mcp/attach.
	if _, err := clientSide.Write([]byte(" ")); err != nil {
		t.Fatal(err)
	}
	return clientSide
}

func newClient(t *testing.T, socket net.Conn) *client {
	t.Helper()
	return readClient(t, socket, expiry(t))
}

// A synctest bubble detects deadlocks itself and forbids t.Deadline.
func bubbleClient(t *testing.T, s *Server) *client {
	t.Helper()
	return readClient(t, connectedPipe(t, s), nil)
}

func readClient(t *testing.T, socket net.Conn, expired <-chan time.Time) *client {
	t.Helper()
	c := &client{t: t, conn: socket, messages: make(chan message, 1024), expired: expired}
	go func() {
		decoder := json.NewDecoder(socket)
		for {
			var m message
			if decoder.Decode(&m) != nil {
				close(c.messages)
				return
			}
			c.messages <- m
		}
	}()
	t.Cleanup(func() { socket.Close() })
	return c
}

// next returns the oldest message that matches, keeping the others for later
// calls.
func (c *client) next(matches func(message) bool) message {
	c.t.Helper()
	for i, m := range c.backlog {
		if matches(m) {
			c.backlog = append(c.backlog[:i], c.backlog[i+1:]...)
			return m
		}
	}
	for {
		select {
		case m, ok := <-c.messages:
			if !ok {
				c.t.Fatal("connection closed")
			}
			if matches(m) {
				return m
			}
			c.backlog = append(c.backlog, m)
		case <-c.expired:
			c.t.Fatal("no matching message before the test's deadline")
		}
	}
}

// expiry fires shortly before go test's -timeout stops the test binary, so a
// wait for an event that never comes fails with what it waited for. Waits
// have no shorter deadline: each one is for an event the test caused, and a
// loaded machine can delay it by any amount, such as a git command.
func expiry(t *testing.T) <-chan time.Time {
	t.Helper()
	deadline, ok := t.Deadline()
	if !ok {
		return nil
	}
	return time.After(time.Until(deadline) - 5*time.Second)
}

// received drains pending reads and returns this session's unmatched
// notifications, oldest first.
func (c *client) received(sessionID string) []message {
	c.drain()
	var mine []message
	for _, m := range c.backlog {
		if m.Method != "" && m.sessionID() == sessionID {
			mine = append(mine, m)
		}
	}
	return mine
}

// created drains pending reads and returns the unmatched session/created
// notifications, oldest first.
func (c *client) created() []message {
	c.drain()
	var matched []message
	for _, m := range c.backlog {
		if m.Method == "session/created" {
			matched = append(matched, m)
		}
	}
	return matched
}

// drain moves every message already read into the backlog.
func (c *client) drain() {
	c.t.Helper()
	for {
		select {
		case m, ok := <-c.messages:
			if !ok {
				c.t.Fatal("connection closed")
			}
			c.backlog = append(c.backlog, m)
		default:
			return
		}
	}
}

func (c *client) forget(sessionID string) {
	c.received(sessionID)
	kept := c.backlog[:0]
	for _, m := range c.backlog {
		if m.Method == "" || m.sessionID() != sessionID {
			kept = append(kept, m)
		}
	}
	c.backlog = kept
}

func (c *client) send(method string, params any) string {
	c.t.Helper()
	c.nextID++
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.nextID, "method": method, "params": params})
	if _, err := c.conn.Write(append(line, '\n')); err != nil {
		c.t.Fatal(err)
	}
	return fmt.Sprint(c.nextID)
}

func (c *client) response(id string) message {
	c.t.Helper()
	return c.next(func(m message) bool { return string(m.ID) == id })
}

func (c *client) request(method string, params any) message {
	c.t.Helper()
	return c.response(c.send(method, params))
}

func (c *client) call(method string, params any) json.RawMessage {
	c.t.Helper()
	response := c.request(method, params)
	if response.Error != nil {
		c.t.Fatalf("%s: %+v", method, response.Error)
	}
	return response.Result
}

// updateWhere returns the session's next update that matches, keeping the
// other messages for later calls.
func (c *client) updateWhere(sessionID string, matches func(agent.Update) bool) agent.Update {
	c.t.Helper()
	var u agent.Update
	c.next(func(m message) bool {
		if m.Method != "session/update" || m.sessionID() != sessionID {
			return false
		}
		u = agent.Update{}
		json.Unmarshal(m.Params, &u)
		return matches(u)
	})
	return u
}

// update returns the session's next update of kind.
func (c *client) update(sessionID, kind string) agent.Update {
	c.t.Helper()
	return c.updateWhere(sessionID, func(u agent.Update) bool { return u.Type == kind })
}

// updates drains pending reads and returns the session's unmatched updates,
// oldest first.
func (c *client) updates(sessionID string) []agent.Update {
	c.t.Helper()
	var updates []agent.Update
	for _, m := range c.received(sessionID) {
		if m.Method == "session/update" {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			updates = append(updates, u)
		}
	}
	return updates
}

// idle waits for the session to report itself idle.
// configuredParams are a session/configured notification's params.
type configuredParams struct {
	agent.Settings
	Pending *agent.ModelEffort `json:"pending"`
	Error   string             `json:"error"`
}

// configured returns the params of the next session/configured notification
// for sessionID.
func (c *client) configured(sessionID string) configuredParams {
	c.t.Helper()
	var params configuredParams
	json.Unmarshal(c.next(func(m message) bool { return m.Method == "session/configured" && m.sessionID() == sessionID }).Params, &params)
	return params
}

func (c *client) idle(sessionID string) {
	c.t.Helper()
	c.updateWhere(sessionID, func(u agent.Update) bool { return u.Type == agent.UpdateState && u.State == agent.StateIdle })
}

// addWorkspace adds path as a workspace and returns its ID.
func addWorkspace(t *testing.T, c *client, path string) string {
	t.Helper()
	var workspace struct {
		WorkspaceID string `json:"workspace_id"`
	}
	json.Unmarshal(c.call("workspace/create", map[string]string{"path": path}), &workspace)
	return workspace.WorkspaceID
}

// createFake creates a session in workspaceID with the fake harness's model m
// in Manual and the first message text, with fields added or replacing those,
// and returns its ID.
func createFake(t *testing.T, c *client, workspaceID, text string, fields map[string]any) string {
	t.Helper()
	params := map[string]any{"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "text": text}
	maps.Copy(params, fields)
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", params), &created)
	return created.SessionID
}

// fakeSession is a stored session with the fake harness's model m in Manual.
func fakeSession(id string) *store.Session {
	return &store.Session{ID: id, Harness: "fake", Model: "m", PermissionMode: "manual"}
}

// storeParked stores a workspace at dir holding sessions, parked and never
// started, for a server that opens st later, and returns the workspace's ID.
// A session without a directory or creation time gets dir and now.
func storeParked(t *testing.T, st *store.Store, dir string, sessions ...*store.Session) string {
	t.Helper()
	workspaceID := newID()
	if err := st.AddWorkspace(&store.Workspace{ID: workspaceID, Path: dir, CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, sess := range sessions {
		if sess.Directory == "" {
			sess.Directory = dir
		}
		if sess.CreatedAt.IsZero() {
			sess.CreatedAt = time.Now()
		}
		if err := st.AddSession(workspaceID, sess); err != nil {
			t.Fatal(err)
		}
	}
	return workspaceID
}

// standInClaude puts an executable script named claude in dir and dir first
// on PATH.
func standInClaude(t *testing.T, dir, script string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// attach connects as the MCP forwarder of a session.
func attach(t *testing.T, s *Server, sessionID string) *client {
	t.Helper()
	c := connect(t, s)
	c.call("mcp/attach", map[string]string{"session_id": sessionID})
	return c
}

func runningID(s *Server, id string) string {
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	token := make(chan string, 1)
	sess.post(func() { token <- sess.life.phase.(*phaseRunning).runID })
	return <-token
}

// Attach with the identity of the session's running harness.
func attachRunning(t *testing.T, s *Server, id string) *client {
	t.Helper()
	m := connect(t, s)
	m.call("mcp/attach", map[string]string{"session_id": id, "run_id": runningID(s, id)})
	return m
}

// Hold a fake turn on a native approval distinct from the MCP call it makes.
func activeCaller(t *testing.T, s *Server, c *client, id string) (*client, func()) {
	t.Helper()
	c.call("session/send", map[string]string{"session_id": id, "text": "approve Caller {}"})
	u := c.update(id, agent.UpdateApproval)
	return attachRunning(t, s, id), func() {
		c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{}})
	}
}

// allowedCreation exercises the creation handler beyond authorization.
func allowedCreation(t *testing.T, s *Server, c *client, id string, args any) (string, bool) {
	t.Helper()
	m, finish := activeCaller(t, s, c, id)
	defer finish()
	call := m.send("tools/call", map[string]any{"name": "create_top_level_session", "arguments": args})
	u := c.update(id, agent.UpdateApproval)
	c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{}})
	return m.toolResult("create_top_level_session", m.response(call).Result)
}

// tool calls an MCP tool and returns its text and whether it is a refusal.
func (c *client) tool(name string, arguments any) (string, bool) {
	c.t.Helper()
	return c.toolResult(name, c.call("tools/call", map[string]any{"name": name, "arguments": arguments}))
}

func (c *client) toolResult(name string, raw json.RawMessage) (string, bool) {
	c.t.Helper()
	var result struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	if err := json.Unmarshal(raw, &result); err != nil || len(result.Content) != 1 {
		c.t.Fatalf("%s returned %s", name, raw)
	}
	return result.Content[0].Text, result.IsError
}

func (c *client) messageChild(to, text string) {
	c.t.Helper()
	if reply, refused := c.tool("send_message", map[string]string{"to": to, "text": text}); refused {
		c.t.Fatal(reply)
	}
}

// childResult is create_session's result.
type childResult struct {
	SessionID string `json:"session_id"`
	Name      string `json:"name"`
	Harness   string `json:"harness"`
	agent.Settings
	Directory string `json:"directory"`
}

// child calls create_session as c's session and fails unless it succeeds.
func (c *client) child(arguments any) childResult {
	c.t.Helper()
	text, refused := c.tool("create_session", arguments)
	var child childResult
	if err := json.Unmarshal([]byte(text), &child); refused || err != nil {
		c.t.Fatalf("create_session %v returned %q, %v", arguments, text, refused)
	}
	return child
}

// topLevel calls create_top_level_session as c's session and fails unless it
// succeeds.
func (c *client) topLevel(arguments map[string]any) created {
	c.t.Helper()
	text, refused := c.tool("create_top_level_session", arguments)
	var started created
	if err := json.Unmarshal([]byte(text), &started); refused || err != nil {
		c.t.Fatalf("create_top_level_session %v returned %q, %v", arguments, text, refused)
	}
	return started
}

// listedEntry is a session's workspace/list entry and the workspace that
// lists it.
type listedEntry struct {
	WorkspaceID string
	sessionInfo
}

// allListed lists every session workspace/list returns, in order.
func allListed(t *testing.T, c *client) []listedEntry {
	t.Helper()
	var list struct {
		Workspaces []struct {
			WorkspaceID string        `json:"workspace_id"`
			Sessions    []sessionInfo `json:"sessions"`
		} `json:"workspaces"`
	}
	if err := json.Unmarshal(c.call("workspace/list", map[string]any{}), &list); err != nil {
		t.Fatal(err)
	}
	var entries []listedEntry
	for _, w := range list.Workspaces {
		for _, sess := range w.Sessions {
			entries = append(entries, listedEntry{w.WorkspaceID, sess})
		}
	}
	return entries
}

// listed returns the entry for sessionID.
func listed(t *testing.T, c *client, sessionID string) listedEntry {
	t.Helper()
	for _, entry := range allListed(t, c) {
		if entry.SessionID == sessionID {
			return entry
		}
	}
	t.Fatalf("session %s is not listed", sessionID)
	return listedEntry{}
}

// workspaceCount is the number of workspaces workspace/list lists.
func workspaceCount(t *testing.T, c *client) int {
	t.Helper()
	var list struct {
		Workspaces []json.RawMessage `json:"workspaces"`
	}
	if err := json.Unmarshal(c.call("workspace/list", map[string]any{}), &list); err != nil {
		t.Fatal(err)
	}
	return len(list.Workspaces)
}

// archivedIn is whether workspace/list lists each session archived.
func archivedIn(t *testing.T, c *client) map[string]bool {
	t.Helper()
	archived := map[string]bool{}
	for _, entry := range allListed(t, c) {
		archived[entry.SessionID] = entry.Archived
	}
	return archived
}

// createFamily creates a session in workspaceID with the first message
// "parent" and fields, its child "kid", and the child's child "grandkid", and
// returns their IDs once each turn's reports are taken and all three are idle.
func createFamily(t *testing.T, s *Server, c *client, workspaceID string, fields map[string]any) (parent, child, grandchild string) {
	t.Helper()
	parent = createFake(t, c, workspaceID, "parent", fields)
	c.idle(parent)
	child = attach(t, s, parent).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	c.idle(child)
	grandchild = attach(t, s, child).child(map[string]string{"name": "grandkid", "title": "Grandkid", "message": "hello"}).SessionID
	reportsTaken(t, c, child, map[string]int{grandchild: 1})
	reportsTaken(t, c, parent, map[string]int{child: 2})
	return parent, child, grandchild
}

// dirNames lists the names in dir, in order.
func dirNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, len(entries))
	for i, entry := range entries {
		names[i] = entry.Name()
	}
	return names
}

// exists reports whether path exists.
func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
