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

// newServer builds a server with New, with the system's temporary directory
// for worktrees. A configuration that names no titling
// harness titles sessions with a titler harness that echoes the prompt.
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
	backlog  []message // read but not yet matched, oldest first
	nextID   int
}

func connect(t *testing.T, s *Server) *client {
	t.Helper()
	serverSide, clientSide := net.Pipe()
	go s.serveConn(serverSide, false)
	return newClient(t, clientSide)
}

func newClient(t *testing.T, socket net.Conn) *client {
	t.Helper()
	c := &client{t: t, conn: socket, messages: make(chan message, 1024)}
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
	expired := expiry(c.t)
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
		case <-expired:
			c.t.Fatal("no matching message before the test's deadline")
		}
	}
}

// expiry fires shortly before go test's -timeout stops the test binary, so a
// wait for an event that never comes fails with what it waited for. Waits
// have no shorter deadline: each one is for an event the test caused, and a
// loaded machine can delay it by any amount, such as a git worktree add.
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

// standIn puts an executable script named name in dir and dir first on PATH.
func standIn(t *testing.T, dir, name, script string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0o755); err != nil {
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

// tool calls an MCP tool and returns its text and whether it is a refusal.
func (c *client) tool(name string, arguments any) (string, bool) {
	c.t.Helper()
	var result struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	raw := c.call("tools/call", map[string]any{"name": name, "arguments": arguments})
	if err := json.Unmarshal(raw, &result); err != nil || len(result.Content) != 1 {
		c.t.Fatalf("%s returned %s", name, raw)
	}
	return result.Content[0].Text, result.IsError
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
