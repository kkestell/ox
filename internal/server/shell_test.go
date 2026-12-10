package server

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck/autochecktest"
	"github.com/kkestell/ox/internal/fake"
)

// Keep the turn open with a native approval. The MCP connection uses the
// identity Ox actually handed to the forwarder, not a caller-selected target.
func shellFixture(t *testing.T, mode string) (*Server, *client, *client, string, string) {
	t.Helper()
	runs := make(chan string, 4)
	s, err := newServer(openStore(t), fakeConfig(1), 0, map[string]agent.Harness{"fake": {Start: func(o agent.Options) (agent.Agent, error) { runs <- o.MCP.Env["OX_RUN_ID"]; return fake.Start(o) }}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	dir := t.TempDir()
	id := createFake(t, c, addWorkspace(t, c, dir), "approve Read {}", map[string]any{"permission_mode": mode})
	c.update(id, "approval")
	m := connect(t, s)
	m.call("mcp/attach", map[string]string{"session_id": id, "run_id": <-runs})
	return s, c, m, id, dir
}
func shellResult(t *testing.T, m *client, name string, args map[string]any, wantError bool) map[string]any {
	t.Helper()
	text, refused := m.tool(name, args)
	if refused != wantError {
		t.Fatalf("%s %v: %s, error=%v", name, args, text, refused)
	}
	var got map[string]any
	if json.Unmarshal([]byte(text), &got) != nil {
		t.Fatalf("not a process result: %s", text)
	}
	return got
}
func TestManagedShell(t *testing.T) {
	_, c, m, id, _ := shellFixture(t, "yolo")
	launch := func(cmd string, failed bool) map[string]any {
		return shellResult(t, m, "shell", map[string]any{"command": cmd}, failed)
	}
	if row := launch("printf fast", false); row["output"] != "fast" || row["exit_code"] != float64(0) {
		t.Fatal(row)
	}
	if row := launch("exit 7", true); row["exit_code"] != float64(7) {
		t.Fatal(row)
	}
	if row := launch("cat", false); row["state"] != "exited" || row["output"] != "" || row["exit_code"] != float64(0) {
		t.Fatal(row)
	}
	row := shellResult(t, m, "shell", map[string]any{"command": "cat; exit 3", "stdin": true}, false)
	if row["state"] != "background" {
		t.Fatal(row)
	}
	pid := row["process_id"].(string)
	if text, err := m.tool("shell_process", map[string]any{"action": "list"}); err || !strings.Contains(text, pid) {
		t.Fatal(text)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "write", "process_id": pid, "text": "hello", "close_stdin": true}, false)
	u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	if u.MessageID == "" || u.ShellCompletion.ProcessID != pid || u.ShellCompletion.Output != "hello" || *u.ShellCompletion.ExitCode != 3 {
		t.Fatal(u)
	}
	for range 2 {
		got := shellResult(t, m, "shell_process", map[string]any{"action": "read", "process_id": pid}, false)
		if got["output"] != "hello" || got["state"] != "exited" {
			t.Fatal(got)
		}
	}
	var snap struct {
		Processes []processRow  `json:"processes"`
		Queued    []agent.Input `json:"queued"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snap)
	if len(snap.Processes) != 4 || len(snap.Queued) != 1 || snap.Queued[0].MessageID != u.MessageID {
		t.Fatalf("snapshot %+v", snap)
	}
	p := shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "background": true}, false)
	c.call("session/stop_process", map[string]any{"session_id": id, "process_id": p["process_id"]})
	u = c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	if !u.ShellCompletion.Stopped || u.ShellCompletion.ProcessID != p["process_id"] {
		t.Fatal(u)
	}
}
func TestShellBareSearch(t *testing.T) {
	if _, err := exec.LookPath("rg"); err != nil {
		t.Skip("rg is not installed")
	}
	_, _, m, _, dir := shellFixture(t, "yolo")
	if err := os.WriteFile(filepath.Join(dir, "match.txt"), []byte("needle\n"), 0600); err != nil {
		t.Fatal(err)
	}
	row := shellResult(t, m, "shell", map[string]any{"command": "rg -l needle"}, false)
	if row["state"] != "exited" || row["output"] != "match.txt\n" || row["exit_code"] != float64(0) {
		t.Fatal(row)
	}
}
func TestManagedShellApproval(t *testing.T) {
	_, c, m, id, dir := shellFixture(t, "manual")
	request := func(meta map[string]any) string {
		return m.send("tools/call", map[string]any{"name": "shell", "arguments": map[string]any{"command": "touch approved"}, "_meta": meta})
	}
	checkID := func(raw json.RawMessage, want string) {
		t.Helper()
		var req liveRequest
		if err := json.Unmarshal(raw, &req); err != nil || req.ToolUseID != want {
			t.Fatalf("approval %s, want tool_use_id %q", raw, want)
		}
	}
	answer := func(rid string, res map[string]any) message {
		return c.request("session/approve", map[string]any{"session_id": id, "request_id": rid, "response": res})
	}
	i := request(map[string]any{"claudecode/toolUseId": "toolu_1", "progressToken": 1})
	u := c.update(id, "approval")
	checkID(u.Request, "toolu_1")
	var snap agent.Snapshot
	raw := c.call("session/get", map[string]string{"session_id": id})
	if err := json.Unmarshal(raw, &snap); err != nil || snap.State != "requires_action" || !strings.Contains(string(raw), `"Read"`) {
		t.Fatal(string(raw))
	}
	idx := slices.IndexFunc(snap.Approvals, func(a agent.Approval) bool { return a.RequestID == u.RequestID })
	if idx < 0 {
		t.Fatalf("missing pending shell approval %q", u.RequestID)
	}
	checkID(snap.Approvals[idx].Request, "toolu_1")
	c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "yolo"})
	if snapshot := string(c.call("session/get", map[string]string{"session_id": id})); !strings.Contains(snapshot, u.RequestID) {
		t.Fatal("changing mode answered an outstanding request")
	}
	answer(u.RequestID, map[string]any{"behavior": "deny", "message": "no"})
	c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "manual"})
	if r := m.response(i); !strings.Contains(string(r.Result), "no") {
		t.Fatal(r)
	}
	if _, err := os.Stat(filepath.Join(dir, "approved")); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	i = request(map[string]any{"tool_use_id": "call_1"})
	u = c.update(id, "approval")
	checkID(u.Request, "call_1")
	answer(u.RequestID, map[string]any{"behavior": "allow", "updatedInput": map[string]string{"command": "touch swapped"}})
	m.response(i)
	if _, err := os.Stat(filepath.Join(dir, "approved")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "swapped")); !os.IsNotExist(err) {
		t.Fatal("ran modified arguments")
	}
	request(map[string]any{"tool_use_id": "call_2", "claudecode/toolUseId": "toolu_2"})
	u = c.update(id, "approval")
	checkID(u.Request, "call_2")
	m.conn.Close()
	cancelled := c.update(id, "approval_cancelled")
	if cancelled.RequestID != u.RequestID || answer(u.RequestID, map[string]any{"behavior": "allow"}).Error == nil {
		t.Fatal("disconnected approval stayed live")
	}
}
func TestShellJudgment(t *testing.T) {
	s, c, m, id, dir := shellFixture(t, "auto")
	model := autochecktest.New(t, 0.01)
	s.decider = model.Decider()
	s.harnesses["fake"] = agent.Harness{Start: fake.Start, Instructions: func(string) (string, error) { return "Do not push.", nil }}
	cmd := "rm -rf build"
	args := map[string]any{"command": cmd, "description": "clean generated files"}
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	const judged = "toolu_judged"
	sess.post(func() {
		sess.history.record(agent.Update{Type: agent.UpdateToolUse, ToolUseID: judged, ToolName: "mcp__ox__shell", Input: json.RawMessage(shellJSON(args))}, false)
	})
	raw := m.call("tools/call", map[string]any{"name": "shell", "arguments": args, "_meta": map[string]string{"claudecode/toolUseId": judged}})
	var result struct{ IsError bool }
	if err := json.Unmarshal(raw, &result); err != nil || result.IsError {
		t.Fatal(string(raw))
	}
	seen := model.Asked(t).State
	if len(seen.RecentActions) != 0 {
		t.Fatalf("prior actions include the call under judgment: %q", seen.RecentActions)
	}
	if seen.Dir != dir || seen.Instructions != "Do not push." || seen.Action.Command != cmd || seen.Action.Description != "clean generated files" || len(seen.UserMessages) != 1 {
		t.Fatal(seen)
	}
	model.Fail(500)
	rid := m.send("tools/call", map[string]any{"name": "shell", "arguments": args})
	u := c.update(id, "approval")
	c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Deny{Message: "stop"}})
	m.response(rid)
	if actions := model.Asked(t).State.RecentActions; !slices.Contains(actions, "mcp__ox__shell: "+cmd) {
		t.Fatalf("without an ID, prior actions omit the recorded call: %q", actions)
	}
	model.Hold()
	rid = m.send("tools/call", map[string]any{"name": "shell", "arguments": args})
	<-model.Requests
	_, err := m.conn.Write([]byte(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":` + rid + `}}` + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	if r := m.response(rid); !strings.Contains(string(r.Result), "canceled") {
		t.Fatal(r)
	}
}

func TestShellTurnScope(t *testing.T) {
	_, c, m, id, _ := shellFixture(t, "yolo")
	params := map[string]string{"session_id": id}
	launch := func() string {
		return shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "background": true}, false)["process_id"].(string)
	}
	before := launch()
	var snap agent.Snapshot
	json.Unmarshal(c.call("session/get", params), &snap)
	c.call("session/approve", map[string]any{"session_id": id, "request_id": snap.Approvals[0].RequestID, "response": agent.Allow{}})
	c.idle(id)
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "approve Edit {}"})
	c.update(id, "approval")
	now := launch()
	later := queueLater(t, c, id, "discard on Stop")
	c.call("session/interrupt", params)
	awaitTerminal := func(pid string) {
		t.Helper()
		c.next(func(m message) bool {
			if m.Method != "session/update" || m.sessionID() != id {
				return false
			}
			var u struct{ Processes []processRow }
			json.Unmarshal(m.Params, &u)
			for _, p := range u.Processes {
				if p.ID == pid && !p.Finished.IsZero() {
					return true
				}
			}
			return false
		})
	}
	awaitTerminal(now)
	c.call("session/stop_process", map[string]string{"session_id": id, "process_id": before})
	awaitTerminal(before)
	if q := readQueues(t, c, id); len(q.FollowUps) != 0 || len(q.Queued) != 0 {
		t.Fatalf("paused queues: %+v", q)
	}
	c.call("session/send", map[string]string{"session_id": id, "text": "replacement"})
	if u := c.update(id, "prompt"); u.Text != "approve Edit {}" {
		t.Fatal(u)
	}
	if u := c.update(id, "prompt"); u.Text != "replacement" {
		t.Fatal(u)
	}
	queued := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	if u := c.update(id, "prompt"); u.MessageID == "" || u.MessageID != queued.MessageID || u.ShellCompletion == nil || u.ShellCompletion.ProcessID != before {
		t.Fatal(u)
	}
	c.idle(id)
	var final struct{ History []agent.Update }
	json.Unmarshal(c.call("session/get", params), &final)
	for _, u := range final.History {
		if u.MessageID == later {
			t.Fatal("discarded follow-up was handed off", u)
		}
		if n := u.ShellCompletion; n != nil && n.ProcessID == now {
			t.Fatal("interrupted process woke its turn")
		}
	}
}

func TestShellSteerAndReplace(t *testing.T) {
	_, c, m, id, _ := shellFixture(t, "yolo")
	params := map[string]string{"session_id": id}
	launch := func() string {
		return shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "background": true}, false)["process_id"].(string)
	}
	original := launch()
	var snap agent.Snapshot
	json.Unmarshal(c.call("session/get", params), &snap)
	c.call("session/send", map[string]string{"session_id": id, "text": "approve Edit {}"})
	c.call("session/approve", map[string]any{"session_id": id, "request_id": snap.Approvals[0].RequestID, "response": agent.Allow{}})
	c.update(id, "approval")
	steered := launch()
	replacePrompt(t, c, id, "approve Read {}")
	c.update(id, "approval")
	replacement := launch()
	c.next(func(msg message) bool {
		if msg.Method != "session/update" || msg.sessionID() != id {
			return false
		}
		var u struct{ Processes []processRow }
		json.Unmarshal(msg.Params, &u)
		return len(u.Processes) == 3 && u.Processes[0].ID == original && u.Processes[0].Stopped && u.Processes[1].ID == steered && u.Processes[1].Stopped && u.Processes[2].ID == replacement && u.Processes[2].State == "background"
	})
	var final struct {
		History []agent.Update
		Queued  []agent.Input
	}
	json.Unmarshal(c.call("session/get", params), &final)
	for _, u := range final.History {
		if u.ShellCompletion != nil {
			t.Fatal("obsolete completion", u)
		}
	}
	if len(final.Queued) != 0 {
		t.Fatal(final.Queued)
	}
}

func TestShellCapacity(t *testing.T) {
	s, c, m, id, _ := shellFixture(t, "yolo")
	var first string
	for i := range processLimit {
		p := shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "background": true}, false)
		if i == 0 {
			first = p["process_id"].(string)
		}
	}
	if text, refused := m.tool("shell", map[string]any{"command": "true"}); !refused || !strings.Contains(text, "16 shell processes") {
		t.Fatal(text)
	}
	if text, refused := attach(t, s, id).tool("shell_process", map[string]any{"action": "list"}); !refused || !strings.Contains(text, "running harness") {
		t.Fatalf("stale attachment: %s", text)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "stop", "process_id": first}, false)
	c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == "prompt_queued" && u.ShellCompletion != nil && u.ShellCompletion.ProcessID == first
	})
	last := shellResult(t, m, "shell", map[string]any{"command": "true"}, false)
	var rows []processRow
	text, failed := m.tool("shell_process", map[string]string{"action": "list"})
	if failed || json.Unmarshal([]byte(text), &rows) != nil || len(rows) != processLimit || rows[len(rows)-1].ID != last["process_id"] {
		t.Fatal(text)
	}
	if text, failed := m.tool("shell_process", map[string]string{"action": "read", "process_id": first}); !failed || text != "unknown process_id" {
		t.Fatal(text)
	}
	var snapshot agent.Snapshot
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snapshot)
	if len(snapshot.Queued) != 1 || snapshot.Queued[0].ShellCompletion.ProcessID != first {
		t.Fatal("eviction lost the completion")
	}
}

func TestShellRoutes(t *testing.T) {
	for _, mode := range []string{"manual", "auto", "yolo"} {
		t.Run(mode, func(t *testing.T) {
			_, c, m, id, _ := shellFixture(t, mode)
			call := func(name string, args map[string]any, ask bool) string {
				t.Helper()
				rid := m.send("tools/call", map[string]any{"name": name, "arguments": args})
				if ask {
					u := c.update(id, "approval")
					var req liveRequest
					json.Unmarshal(u.Request, &req)
					if req.ToolName != "mcp__ox__"+name || string(req.Input) != shellJSON(args) {
						t.Fatalf("unexpected request %s", u.Request)
					}
					c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{}})
				}
				var result struct {
					Content []struct{ Text string }
					IsError bool
				}
				json.Unmarshal(m.response(rid).Result, &result)
				if result.IsError || len(result.Content) != 1 {
					t.Fatal(result)
				}
				return result.Content[0].Text
			}
			var p processRow
			text := call("shell", map[string]any{"command": "cat"}, mode == "manual")
			if err := json.Unmarshal([]byte(text), &p); err != nil || p.ID == "" {
				t.Fatal(text)
			}
			if text, refused := m.tool("shell_process", map[string]any{"action": "write", "process_id": p.ID, "text": "x"}); !refused || text != errNoStdin.Error() {
				t.Fatal(text)
			}
			text = call("shell", map[string]any{"command": "cat", "background": true, "stdin": true}, mode == "manual")
			if err := json.Unmarshal([]byte(text), &p); err != nil || p.ID == "" {
				t.Fatal(text)
			}
			for _, action := range []string{"list", "read", "write", "stop"} {
				args := map[string]any{"action": action}
				if action != "list" {
					args["process_id"] = p.ID
				}
				if action == "write" {
					args["text"] = "test"
				}
				call("shell_process", args, mode != "yolo" && (action == "stop" || action == "write"))
			}
		})
	}
}

func TestShellTeardown(t *testing.T) {
	for _, action := range []string{"archive", "destroy", "shutdown"} {
		t.Run(action, func(t *testing.T) {
			s, c, m, id, _ := shellFixture(t, "yolo")
			params := map[string]string{"session_id": id}
			p := shellResult(t, m, "shell", map[string]any{"command": "echo $$; exec sleep 60", "background": true}, false)
			pid := 0
			for pid == 0 {
				row := shellResult(t, m, "shell_process", map[string]any{"action": "read", "process_id": p["process_id"]}, false)
				pid, _ = strconv.Atoi(strings.TrimSpace(row["output"].(string)))
			}
			if r := c.request("session/archive", params); r.Error == nil || syscall.Kill(pid, 0) != nil {
				t.Fatalf("busy preflight touched the process: %+v", r)
			}
			switch action {
			case "archive":
				var snapshot agent.Snapshot
				json.Unmarshal(c.call("session/get", params), &snapshot)
				c.call("session/approve", map[string]any{"session_id": id, "request_id": snapshot.Approvals[0].RequestID, "response": agent.Allow{}})
				c.idle(id)
				c.call("session/archive", params)
				snap := string(c.call("session/get", params))
				if !strings.Contains(snap, `"processes":[]`) || strings.Contains(snap, `"shell_completion"`) {
					t.Fatal(snap)
				}
			case "destroy":
				c.call("session/destroy", params)
			case "shutdown":
				s.Close()
			}
			if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
				t.Fatalf("process %d survived %s: %v", pid, action, err)
			}
		})
	}
}

// Attach as the harness in this fake session; the tool itself cannot choose a session.
func attachRunning(t *testing.T, s *Server, id string) *client {
	t.Helper()
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	token := make(chan string, 1)
	sess.post(func() { token <- sess.life.phase.(*phaseRunning).runID })
	m := connect(t, s)
	m.call("mcp/attach", map[string]string{"session_id": id, "run_id": <-token})
	return m
}

func TestShellIsolation(t *testing.T) {
	s, c, m, _, _ := shellFixture(t, "yolo")
	other := createFake(t, c, addWorkspace(t, c, t.TempDir()), "approve Read {}", map[string]any{"permission_mode": "yolo"})
	c.update(other, "approval")
	peer := attachRunning(t, s, other)
	p := shellResult(t, m, "shell", map[string]any{"command": "exec sleep 60", "background": true, "stdin": true}, false)
	pid := p["process_id"]
	if text, refused := peer.tool("shell_process", map[string]any{"action": "stop", "process_id": pid}); !refused || text != "unknown process_id" {
		t.Fatal(text)
	}
	if r := c.request("session/stop_process", map[string]any{"session_id": other, "process_id": pid}); r.Error == nil {
		t.Fatal(r)
	}
	// Flood an unread pipe. The other requests must not wait for a write deadline.
	var writes []string
	for range 24 {
		writes = append(writes, m.send("tools/call", map[string]any{"name": "shell_process", "arguments": map[string]any{"action": "write", "process_id": pid, "text": strings.Repeat("x", 16<<10)}}))
	}
	if text, failed := m.tool("shell_process", map[string]any{"action": "list"}); failed || !strings.Contains(text, pid.(string)) {
		t.Fatal(text)
	}
	if p := shellResult(t, peer, "shell", map[string]any{"command": "pwd"}, false); p["exit_code"] != float64(0) {
		t.Fatal(p)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "stop", "process_id": pid}, false)
	for _, w := range writes {
		response := m.response(w)
		if strings.Contains(string(response.Result), "timeout") {
			t.Fatalf("write blocked stop: %s", response.Result)
		}
	}
}

func TestShellCompletionAudience(t *testing.T) {
	r := newReporting(t)
	c := r.c
	child := r.child("actor", "Actor", "ready")
	reportsTaken(t, c, r.p, map[string]int{child: 1})
	c.forget(child)
	c.forget(r.p)
	params := map[string]string{"session_id": child}
	c.call("session/configure", map[string]string{"session_id": child, "permission_mode": "yolo"})
	c.call("session/send", map[string]string{"session_id": child, "text": "approve Read {}"})
	ask := c.update(child, "approval")
	m := attachRunning(t, r.s, child)
	p := shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "background": true}, false)
	c.call("session/approve", map[string]any{"session_id": child, "request_id": ask.RequestID, "response": agent.Allow{}})
	c.idle(child)
	c.forget(child)
	// The intervening parent-only turn must not become the completion's audience.
	r.fromP.messageChild(child, "intervening")
	reportsTaken(t, c, r.p, map[string]int{child: 1})
	c.idle(child)
	c.forget(child)
	c.forget(r.p)
	unread := listed(t, c, child).Unread
	c.call("session/stop_process", map[string]any{"session_id": child, "process_id": p["process_id"]})
	u := c.update(child, "prompt")
	if u.ShellCompletion == nil || u.ShellCompletion.ProcessID != p["process_id"] {
		t.Fatal(u)
	}
	if result := c.update(child, "result").Result; !result.Quiet {
		t.Fatal(result)
	}
	c.idle(child)
	if got := listed(t, c, child).Unread; got != unread {
		t.Fatalf("quiet completion changed unread %d to %d", unread, got)
	}
	var snap struct{ History []agent.Update }
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": r.p}), &snap)
	for _, u := range snap.History {
		for _, report := range u.Reports {
			if strings.Contains(report.Text, p["process_id"].(string)) {
				t.Fatal("user's child reply went to its parent", report)
			}
		}
	}
	json.Unmarshal(c.call("session/get", params), &snap)
	if text := transcriptPage(snap.History, len(snap.History)); !strings.Contains(text, "Shell process "+p["process_id"].(string)+":") {
		t.Fatal(text)
	}
}

func TestShellFamilyArchive(t *testing.T) {
	r := newReporting(t)
	c := r.c
	child := r.child("member", "Member", "ready")
	reportsTaken(t, c, r.p, map[string]int{child: 1})
	pids := map[string]int{}
	approvals := map[string]string{}
	for _, id := range []string{r.p, child} {
		c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "yolo"})
		c.call("session/send", map[string]string{"session_id": id, "text": "approve Read {}"})
		approvals[id] = c.update(id, "approval").RequestID
		m := attachRunning(t, r.s, id)
		row := shellResult(t, m, "shell", map[string]any{"command": "echo $$; exec sleep 60", "background": true}, false)
		for pids[id] == 0 {
			row = shellResult(t, m, "shell_process", map[string]any{"action": "read", "process_id": row["process_id"]}, false)
			pids[id], _ = strconv.Atoi(strings.TrimSpace(row["output"].(string)))
		}
	}
	if resp := c.request("session/archive", map[string]string{"session_id": r.p}); resp.Error == nil {
		t.Fatal("archived a busy family")
	}
	for id, pid := range pids {
		if err := syscall.Kill(pid, 0); err != nil {
			t.Fatal(err)
		}
		c.forget(id) // wait for this approval's turn, not the earlier family setup
		c.call("session/approve", map[string]any{"session_id": id, "request_id": approvals[id], "response": agent.Allow{}})
		c.update(id, "result")
		c.idle(id)
	}
	c.call("session/archive", map[string]string{"session_id": r.p})
	for id, pid := range pids {
		if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
			t.Fatalf("family member %s process %d survived", id, pid)
		}
		snap := string(c.call("session/get", map[string]string{"session_id": id}))
		if strings.Contains(snap, `"shell_completion"`) {
			t.Fatal(snap)
		}
	}
}

func TestShellPromotionOrdering(t *testing.T) {
	s, c, m, id, _ := shellFixture(t, "yolo")
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	// Deliver the timer event after exit has consumed its reply. The actual
	// timer can already have posted this op when its Stop returns false.
	fast := shellResult(t, m, "shell", map[string]any{"command": "true"}, false)
	sess.post(func() { sess.promote(sess.findProcess(fast["process_id"].(string))) })
	// Hold the command open; now deliver the same timer event before exit.
	rid := m.send("tools/call", map[string]any{"name": "shell", "arguments": map[string]any{"command": "cat", "stdin": true}})
	var pid string
	c.next(func(msg message) bool {
		if msg.Method != "session/update" || msg.sessionID() != id {
			return false
		}
		var data struct{ Processes []processRow }
		json.Unmarshal(msg.Params, &data)
		for _, p := range data.Processes {
			if p.Command == "cat" && p.State == "waiting" {
				pid = p.ID
				return true
			}
		}
		return false
	})
	sess.post(func() { sess.promote(sess.findProcess(pid)) })
	if res := m.response(rid); !strings.Contains(string(res.Result), "background") {
		t.Fatal(res)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "write", "process_id": pid, "text": "", "close_stdin": true}, false)
	c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	var snap agent.Snapshot
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snap)
	if len(snap.Queued) != 1 || snap.Queued[0].ShellCompletion.ProcessID != pid {
		t.Fatal(snap)
	}
}

func TestShellRejectsArguments(t *testing.T) {
	for _, raw := range []string{`{"action":"list","process_id":"x"}`, `{"action":"read","process_id":"x","text":""}`, `{"action":"stop","process_id":"x","close_stdin":false}`, `{"action":"write","process_id":"x","text":""}`, `{"action":"write","process_id":"x","text":null,"close_stdin":true}`, `null`} {
		if _, err := parseShell("shell_process", json.RawMessage(raw)); err == nil {
			t.Error(raw)
		}
	}
}
