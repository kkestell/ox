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
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck/autochecktest"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
)

// Keep the turn open with a native approval. The MCP connection uses the
// identity Ox actually handed to the forwarder, not a caller-selected target.
func shellFixture(t *testing.T, mode string) (*Server, *client, *client, string, string) {
	t.Helper()
	return shellFixtureWithAgent(t, mode, fake.Start)
}
func shellFixtureWithAgent(t *testing.T, mode string, start func(agent.Options) (agent.Agent, error)) (*Server, *client, *client, string, string) {
	t.Helper()
	runs := make(chan string, 4)
	cfg := fakeConfig(1)
	cfg.Harnesses["fake"] = config.Harness{Models: []config.Model{{ID: "m"}, {ID: "new"}}}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: func(o agent.Options) (agent.Agent, error) { runs <- o.MCP.Env["OX_RUN_ID"]; return start(o) }}}, MCP{})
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
	s, c, m, id, _ := shellFixture(t, "yolo")
	launch := func(cmd, description string, failed bool) map[string]any {
		return shellResult(t, m, "shell", map[string]any{"command": cmd, "description": description}, failed)
	}
	if row := launch("printf fast", "Print fast", false); row["output"] != "fast" || row["exit_code"] != float64(0) || row["description"] != "Print fast" {
		t.Fatal(row)
	}
	if row := launch("exit 7", "Exit with an error", true); row["exit_code"] != float64(7) {
		t.Fatal(row)
	}
	if row := launch("cat", "Read input", false); row["state"] != "exited" || row["output"] != "" || row["exit_code"] != float64(0) {
		t.Fatal(row)
	}
	long := launch("seq 10000", "Print 10000 lines", false)
	file := filepath.Join(s.shells, long["process_id"].(string)+".log")
	if output := long["output"].(string); !strings.Contains(output, "bytes omitted; full output in "+file+" ...]") || strings.Contains(output, "\n5000\n") {
		t.Fatal(output)
	}
	if data, err := os.ReadFile(file); err != nil || !strings.Contains(string(data), "\n5000\n") || !strings.HasSuffix(string(data), "\n10000\n") {
		t.Fatalf("saved %d bytes: %v", len(data), err)
	}
	const description = "Read input"
	row := shellResult(t, m, "shell", map[string]any{"command": "cat; exit 3", "description": description, "stdin": true}, false)
	if row["state"] != "background" || row["description"] != description {
		t.Fatal(row)
	}
	if starts := listed(t, c, id).ProcessStarts; len(starts) != 1 || starts[0].Format(time.RFC3339Nano) != row["started_at"] {
		t.Fatalf("listed process starts %v, want [%v]", starts, row["started_at"])
	}
	pid := row["process_id"].(string)
	if text, err := m.tool("shell_process", map[string]any{"action": "list"}); err || !strings.Contains(text, pid) || !strings.Contains(text, `"description":"Read input"`) {
		t.Fatal(text)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "write", "process_id": pid, "text": "hello", "close_stdin": true}, false)
	u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	if u.MessageID == "" || u.ShellCompletion.ProcessID != pid || u.ShellCompletion.Output != "hello" || *u.ShellCompletion.ExitCode != 3 {
		t.Fatal(u)
	}
	if starts := listed(t, c, id).ProcessStarts; starts != nil {
		t.Fatalf("listed process starts after exit: %v", starts)
	}
	for range 2 {
		got := shellResult(t, m, "shell_process", map[string]any{"action": "read", "process_id": pid}, false)
		if got["output"] != "hello" || got["state"] != "exited" || got["description"] != description {
			t.Fatal(got)
		}
	}
	var snap struct {
		Processes []processRow  `json:"processes"`
		Queued    []agent.Input `json:"queued"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snap)
	if len(snap.Processes) != 5 || snap.Processes[4].Description != description || len(snap.Queued) != 1 || snap.Queued[0].MessageID != u.MessageID {
		t.Fatalf("snapshot %+v", snap)
	}
	pid = backgroundShell(t, m, "sleep 60")
	c.call("session/stop_process", map[string]any{"session_id": id, "process_id": pid})
	u = c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.ShellCompletion != nil })
	if !u.ShellCompletion.Stopped || u.ShellCompletion.ProcessID != pid {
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
	row := shellResult(t, m, "shell", map[string]any{"command": "rg -l needle", "description": "Find matching files"}, false)
	if row["state"] != "exited" || row["output"] != "match.txt\n" || row["exit_code"] != float64(0) {
		t.Fatal(row)
	}
}
func TestManagedShellApproval(t *testing.T) {
	_, c, m, id, dir := shellFixture(t, "manual")
	request := func(meta map[string]any) string {
		return m.send("tools/call", map[string]any{"name": "shell", "arguments": map[string]any{"command": "touch approved", "description": "Create approved file"}, "_meta": meta})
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
	answer(u.RequestID, map[string]any{"behavior": "allow", "updatedInput": map[string]string{"command": "touch swapped", "description": "Create swapped file"}})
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

// holdsCalls waits for the test to release the interrupt, as Pi waits for its
// clear_queue response. Both callbacks still run on the session goroutine.
type holdsCalls struct {
	agent.Agent
	release chan func()
}

func (a holdsCalls) Interrupt(endCalls func(), done func(error)) {
	a.release <- func() { a.Agent.Interrupt(endCalls, done) }
}

func TestStopHoldsToolCallUntilAgentEndsCalls(t *testing.T) {
	for _, tc := range []struct {
		name, cancelled string
		args            map[string]any
	}{
		{"shell", "shell call cancelled", map[string]any{"command": "touch ran", "description": "Create marker"}},
		{"create_session", "tool call cancelled", map[string]any{"name": "child", "title": "Child", "message": "hi", "dir": ".."}},
		{"create_top_level_session", "tool call cancelled", map[string]any{"title": "T", "message": "hi"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			release := make(chan func(), 1)
			s, c, m, id, dir := shellFixtureWithAgent(t, "manual", func(o agent.Options) (agent.Agent, error) {
				a, err := fake.Start(o)
				return holdsCalls{a, release}, err
			})
			call := m.send("tools/call", map[string]any{"name": tc.name, "arguments": tc.args})
			approval := c.update(id, "approval")
			stop := c.send("session/interrupt", map[string]string{"session_id": id})
			if u := c.update(id, "approval_cancelled"); u.RequestID != approval.RequestID {
				t.Fatalf("cancelled approval %q, want %q", u.RequestID, approval.RequestID)
			}
			answer := c.request("session/approve", map[string]any{"session_id": id, "request_id": approval.RequestID, "response": agent.Allow{}})
			if answer.Error == nil || answer.Error.Code != approvalNotPending {
				t.Fatalf("answer to cancelled approval: %+v", answer)
			}
			// A second tool response on the same connection fences the first.
			if text, refused := m.tool("shell_process", map[string]string{"action": "list"}); !refused || text != errPaused.Error() {
				t.Fatalf("list while stopped: %s", text)
			}
			if slices.ContainsFunc(m.backlog, func(msg message) bool { return string(msg.ID) == call }) {
				t.Fatal("tool call was answered before the agent ended calls")
			}
			s.mu.Lock()
			sess := s.sessions[id]
			s.mu.Unlock()
			sess.post(<-release)
			var result struct {
				Content []struct{ Text string }
				IsError bool
			}
			raw := m.response(call).Result
			if err := json.Unmarshal(raw, &result); err != nil || !result.IsError || len(result.Content) != 1 || result.Content[0].Text != tc.cancelled {
				t.Fatalf("cancelled call: %s", raw)
			}
			if r := c.response(stop); r.Error != nil {
				t.Fatal(r.Error)
			}
			if _, err := os.Stat(filepath.Join(dir, "ran")); !os.IsNotExist(err) {
				t.Fatalf("cancelled command: stat ran: %v", err)
			}
			if got := allListed(t, c); len(got) != 1 {
				t.Fatalf("cancelled creation: %v", got)
			}
		})
	}
}

func TestShellJudgment(t *testing.T) {
	s, c, m, id, dir := shellFixture(t, "auto")
	model := autochecktest.New(t, 0.01)
	s.decider = model.Decider()
	cmd := "rm -rf build"
	args := map[string]any{"command": cmd, "description": "clean generated files"}
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	const judged = "toolu_judged"
	sess.post(func() {
		sess.history.record(agent.Update{Type: agent.UpdateToolUse, ToolUseID: "prior_message", ToolName: "mcp__ox__send_message", Input: json.RawMessage(`{"to":"a","text":"a < b && c > d"}`)}, false)
		sess.history.record(agent.Update{Type: agent.UpdateToolUse, ToolUseID: "prior_write", ToolName: "Write", Input: json.RawMessage(`{"file_path":"a.go","content":"private"}`)}, false)
		sess.history.record(agent.Update{Type: agent.UpdateToolUse, ToolUseID: judged, ToolName: "mcp__ox__shell", Input: json.RawMessage(shellJSON(args))}, false)
	})
	raw := m.call("tools/call", map[string]any{"name": "shell", "arguments": args, "_meta": map[string]string{"claudecode/toolUseId": judged}})
	var result struct{ IsError bool }
	if err := json.Unmarshal(raw, &result); err != nil || result.IsError {
		t.Fatal(string(raw))
	}
	seen := model.Asked(t).State
	if want := []string{`mcp__ox__send_message: {"to":"a","text":"a < b && c > d"}`}; !slices.Equal(seen.RecentActions, want) {
		t.Fatalf("prior actions = %q, want %q", seen.RecentActions, want)
	}
	if seen.Dir != dir || seen.Action.Command != cmd || seen.Action.Description != "clean generated files" || len(seen.UserMessages) != 1 {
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
	for _, arrival := range []string{"after Stop", "at harness", "held for model"} {
		t.Run(arrival, func(t *testing.T) {
			_, c, m, id, _ := shellFixture(t, "yolo")
			params := map[string]string{"session_id": id}
			before := backgroundShell(t, m, "exec sleep 600")
			ask := readQueues(t, c, id).Approvals[0]
			c.call("session/approve", map[string]any{"session_id": id, "request_id": ask.RequestID, "response": agent.Allow{}})
			c.idle(id)
			c.forget(id)
			sendUserPrompt(t, c, id, "approve Edit {}")
			c.update(id, "prompt")
			c.update(id, "approval")
			now := backgroundShell(t, m, "exec sleep 600")
			finished := backgroundShell(t, m, "true")
			stale := completionUpdate(c, id, "prompt_queued", finished)
			later := queueLater(t, c, id, "discard on Stop")
			if arrival == "held for model" {
				c.call("session/configure", map[string]string{"session_id": id, "model": "new"})
			}
			finishEarlier := func() { c.call("session/stop_process", map[string]string{"session_id": id, "process_id": before}) }
			var cancelled string
			if arrival != "after Stop" {
				finishEarlier()
				cancelled = completionUpdate(c, id, "prompt_queued", before).MessageID
			}
			c.call("session/interrupt", params)
			if u := completionUpdate(c, id, "prompt_cancelled", finished); u.MessageID != stale.MessageID {
				t.Fatal(u)
			}
			if arrival == "after Stop" {
				finishEarlier()
			} else if u := completionUpdate(c, id, "prompt_cancelled", before); u.MessageID != cancelled {
				t.Fatal(u)
			}
			c.next(func(msg message) bool {
				if msg.Method != "session/update" || msg.sessionID() != id {
					return false
				}
				var u struct{ Processes []processRow }
				json.Unmarshal(msg.Params, &u)
				return len(u.Processes) == 3 && !u.Processes[0].Finished.IsZero() && u.Processes[1].ID == now && u.Processes[1].Stopped
			})
			if q := readQueues(t, c, id); len(q.FollowUps)+len(q.Queued) != 0 || !listed(t, c, id).Paused {
				t.Fatalf("paused queues: %+v", q)
			}
			if arrival == "at harness" {
				c.call("session/resume", params)
			} else {
				resume := sendUserPrompt(t, c, id, "replacement")
				if u := c.update(id, "prompt"); u.MessageID != resume {
					t.Fatal(u)
				}
			}
			queued := completionUpdate(c, id, "prompt_queued", before)
			if u := c.update(id, "prompt"); u.MessageID == "" || u.MessageID == cancelled || u.MessageID != queued.MessageID || u.ShellCompletion == nil || u.ShellCompletion.ProcessID != before {
				t.Fatal(u)
			}
			q := readQueues(t, c, id)
			checkTakenCompletions(t, q, before)
			for _, u := range q.History {
				if u.MessageID == later || u.ShellCompletion != nil && u.ShellCompletion.ProcessID == now {
					t.Fatal("interrupted work was handed off", u)
				}
			}
		})
	}
}

func backgroundShell(t *testing.T, m *client, command string) string {
	t.Helper()
	return shellResult(t, m, "shell", map[string]any{"command": command, "description": "Run background job", "background": true}, false)["process_id"].(string)
}

func completionUpdate(c *client, id, kind, pid string) agent.Update {
	c.t.Helper()
	return c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == kind && u.ShellCompletion != nil && u.ShellCompletion.ProcessID == pid
	})
}

func checkTakenCompletions(t *testing.T, q queueSnapshot, want ...string) {
	t.Helper()
	var taken []string
	for _, u := range q.History {
		if u.Type == "prompt" && u.ShellCompletion != nil {
			taken = append(taken, u.ShellCompletion.ProcessID)
		}
	}
	if !slices.Equal(taken, want) || len(q.Queued) != 0 {
		t.Fatalf("taken completions %v, want %v; queued %+v", taken, want, q.Queued)
	}
}

func TestStopKeepsEarlierCompletion(t *testing.T) {
	for _, ending := range []string{"cancel before result", "cancel after result", "current after result", "replace", "exit"} {
		t.Run(ending, func(t *testing.T) {
			gate := filepath.Join(t.TempDir(), "end-first")
			const cancel = `for uuid in $queued; do
printf '{"type":"command_lifecycle","state":"cancelled","command_uuid":"%s"}\n' "$uuid"
done
`
			const aborted = `echo '{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}'
`
			const idle = `echo '{"type":"system","subtype":"session_state_changed","state":"idle"}'
`
			const result = `echo '{"type":"result","subtype":"success","result":"done"}'
`
			stop := aborted + cancel
			switch ending {
			case "cancel before result":
				stop = cancel + aborted
			case "exit":
				stop = "exit 1\n"
			}
			s, c, _ := claudeReporting(t, takePrompt+"while [ ! -e '"+gate+"' ]; do sleep 0.05; done\n"+result+idle+takePrompt+`queued=
while read line; do
case "$line" in
*'"subtype":"interrupt"'*) break;;
*'"type":"user"'*) uuid=${line##*'"uuid":"'}; queued="$queued ${uuid%%'"'*}";;
*) exit 2;;
esac
done
`+stop+idle+"while true; do\n"+takePrompt+result+idle+"done")
			const id = "child"
			params := map[string]string{"session_id": id}
			c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "yolo"})
			sendUserPrompt(t, c, id, "first")
			c.update(id, "prompt")
			m := attachRunning(t, s, id)
			var earlier string
			if ending != "current after result" {
				earlier = backgroundShell(t, m, "exec sleep 600")
			}
			if err := os.WriteFile(gate, nil, 0600); err != nil {
				t.Fatal(err)
			}
			c.idle(id)
			sendUserPrompt(t, c, id, "second")
			c.update(id, "prompt")
			var written agent.Update
			if earlier != "" {
				c.call("session/stop_process", map[string]string{"session_id": id, "process_id": earlier})
				written = completionUpdate(c, id, "prompt_queued", earlier)
			}
			current := backgroundShell(t, m, "true")
			completionUpdate(c, id, "prompt_queued", current)
			var resume string
			if ending == "replace" {
				resume = replacePrompt(t, c, id, "replacement")
			} else {
				r := c.request("session/interrupt", params)
				if r.Error != nil && ending != "exit" {
					t.Fatal(r.Error)
				}
			}
			completionUpdate(c, id, "prompt_cancelled", current)
			if earlier != "" {
				completionUpdate(c, id, "prompt_cancelled", earlier)
			}
			if ending == "exit" {
				c.update(id, "parked")
				if !listed(t, c, id).Paused {
					t.Fatal("exit released Stop")
				}
				c.call("session/resume", params)
				checkTakenCompletions(t, readQueues(t, c, id))
				if listed(t, c, id).State != agent.StateParked {
					t.Fatal("resume restarted the process")
				}
				return
			}
			if resume == "" {
				resume = sendUserPrompt(t, c, id, "resume")
			}
			if u := c.update(id, "prompt"); u.MessageID != resume {
				t.Fatal("first input on resume:", u)
			}
			if earlier == "" {
				checkTakenCompletions(t, readQueues(t, c, id))
				return
			}
			if u := c.update(id, "prompt"); u.ShellCompletion == nil || u.ShellCompletion.ProcessID != earlier || u.MessageID == written.MessageID {
				t.Fatal(u)
			}
			checkTakenCompletions(t, readQueues(t, c, id), earlier)
		})
	}
}

func TestShellSteerAndReplace(t *testing.T) {
	_, c, m, id, _ := shellFixture(t, "yolo")
	params := map[string]string{"session_id": id}
	original := backgroundShell(t, m, "sleep 60")
	var snap agent.Snapshot
	json.Unmarshal(c.call("session/get", params), &snap)
	c.call("session/send", map[string]string{"session_id": id, "text": "approve Edit {}"})
	c.call("session/approve", map[string]any{"session_id": id, "request_id": snap.Approvals[0].RequestID, "response": agent.Allow{}})
	c.update(id, "approval")
	steered := backgroundShell(t, m, "sleep 60")
	replacePrompt(t, c, id, "approve Read {}")
	c.update(id, "approval")
	replacement := backgroundShell(t, m, "sleep 60")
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
		pid := backgroundShell(t, m, "sleep 60")
		if i == 0 {
			first = pid
		}
	}
	if text, refused := m.tool("shell", map[string]any{"command": "true", "description": "Check capacity"}); !refused || !strings.Contains(text, "16 shell processes") {
		t.Fatal(text)
	}
	if text, refused := attach(t, s, id).tool("shell_process", map[string]any{"action": "list"}); !refused || !strings.Contains(text, "running harness") {
		t.Fatalf("stale attachment: %s", text)
	}
	shellResult(t, m, "shell_process", map[string]any{"action": "stop", "process_id": first}, false)
	c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == "prompt_queued" && u.ShellCompletion != nil && u.ShellCompletion.ProcessID == first
	})
	last := shellResult(t, m, "shell", map[string]any{"command": "true", "description": "Check capacity"}, false)
	var rows []processRow
	text, failed := m.tool("shell_process", map[string]string{"action": "list"})
	if failed || json.Unmarshal([]byte(text), &rows) != nil || len(rows) != processLimit || rows[len(rows)-1].ID != last["process_id"] {
		t.Fatal(text)
	}
	if text, failed := m.tool("shell_process", map[string]string{"action": "read", "process_id": first}); !failed || text != "unknown process_id" {
		t.Fatal(text)
	}
	if _, err := os.Stat(filepath.Join(s.shells, first+".log")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("evicted process kept its output file: %v", err)
	}
	var snapshot agent.Snapshot
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snapshot)
	if len(snapshot.Queued) != 1 || snapshot.Queued[0].ShellCompletion.ProcessID != first {
		t.Fatal("eviction lost the completion")
	}
}

func TestNewClearsShellOutput(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "shell-output")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"stale.log", "other.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := fakeConfig(1)
	cfg.Titling.Harness, cfg.AutoParkMinutes = "titler", new(int)
	s, err := New(openStore(t), cfg, map[string]agent.Harness{"fake": {Start: fake.Start}, "titler": {Ask: fake.Ask}}, MCP{}, dir, "", nil, openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	if _, err := os.Stat(filepath.Join(dir, "stale.log")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale output survived: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "other.txt")); err != nil {
		t.Fatal(err)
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
			text := call("shell", map[string]any{"command": "cat", "description": "Read input"}, mode == "manual")
			if err := json.Unmarshal([]byte(text), &p); err != nil || p.ID == "" {
				t.Fatal(text)
			}
			if text, refused := m.tool("shell_process", map[string]any{"action": "write", "process_id": p.ID, "text": "x"}); !refused || text != errNoStdin.Error() {
				t.Fatal(text)
			}
			text = call("shell", map[string]any{"command": "cat", "description": "Read input", "background": true, "stdin": true}, mode == "manual")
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
			p := shellResult(t, m, "shell", map[string]any{"command": "echo $$; exec sleep 60", "description": "Print PID and wait", "background": true}, false)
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
				c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "manual"})
				call := m.send("tools/call", map[string]any{"name": "create_top_level_session", "arguments": map[string]any{"title": "T", "message": "hi"}})
				u := c.update(id, agent.UpdateApproval)
				c.call("session/destroy", params)
				first := c.next(func(msg message) bool {
					if msg.sessionID() != id {
						return false
					}
					var update agent.Update
					return msg.Method == "session/destroyed" || (msg.Method == "session/update" && json.Unmarshal(msg.Params, &update) == nil && update.Type == agent.UpdateApprovalCancelled && update.RequestID == u.RequestID)
				})
				if first.Method == "session/destroyed" {
					t.Fatal("session disappeared before its creation card was withdrawn")
				}
				if text, refused := m.toolResult("create_top_level_session", m.response(call).Result); !refused || text != "tool call cancelled" {
					t.Fatal(text)
				}
				if got := allListed(t, c); len(got) != 0 {
					t.Fatal(got)
				}
			case "shutdown":
				s.Close()
			}
			if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
				t.Fatalf("process %d survived %s: %v", pid, action, err)
			}
			if _, err := os.Stat(filepath.Join(s.shells, p["process_id"].(string)+".log")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("output file survived %s: %v", action, err)
			}
		})
	}
}

func TestShellIsolation(t *testing.T) {
	s, c, m, _, _ := shellFixture(t, "yolo")
	other := createFake(t, c, addWorkspace(t, c, t.TempDir()), "approve Read {}", map[string]any{"permission_mode": "yolo"})
	c.update(other, "approval")
	peer := attachRunning(t, s, other)
	p := shellResult(t, m, "shell", map[string]any{"command": "exec sleep 60", "description": "Hold stdin open", "background": true, "stdin": true}, false)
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
	if p := shellResult(t, peer, "shell", map[string]any{"command": "pwd", "description": "Print directory"}, false); p["exit_code"] != float64(0) {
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
	p := shellResult(t, m, "shell", map[string]any{"command": "sleep 60", "description": "Wait for stop", "background": true}, false)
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

func TestNotifyUserAcrossAudienceChange(t *testing.T) {
	gate := filepath.Join(t.TempDir(), "end-user-turn")
	s, c, fromParent := claudeReporting(t, takePrompt+"while [ ! -e '"+gate+"' ]; do sleep 0.05; done\n"+`echo '{"type":"result","subtype":"success","result":"user reply"}'
echo '{"type":"system","subtype":"session_state_changed","state":"idle"}'
`+takePrompt+takePrompt+`echo '{"type":"result","subtype":"success","result":"parent reply"}'
echo '{"type":"system","subtype":"session_state_changed","state":"idle"}'
exec cat >/dev/null
`)
	const child, parent = "child", "parent-session"
	c.call("session/configure", map[string]string{"session_id": child, "permission_mode": "yolo"})
	sendUserPrompt(t, c, child, "work")
	c.update(child, "prompt")
	m := attachRunning(t, s, child)
	pid := backgroundShell(t, m, "exec sleep 600")
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	c.update(child, "result")
	c.idle(child)
	unread := listed(t, c, child).Unread
	c.forget(child)
	c.call("session/stop_process", map[string]string{"session_id": child, "process_id": pid})
	completionUpdate(c, child, "prompt", pid)
	if text, refused := m.tool("notify_user", map[string]any{}); refused || text != "The user will be notified when this turn ends." {
		t.Fatalf("notify_user returned %q, refused %t", text, refused)
	}
	fromParent.messageChild(child, "parent question")
	reports := slices.Concat(reportPrompts(reportsTaken(t, c, parent, map[string]int{child: 1}))...)
	if len(reports) != 1 || reports[0].Text != "parent reply" {
		t.Fatalf("parent took reports %+v", reports)
	}
	if got := listed(t, c, child).Unread; got <= unread {
		t.Fatalf("accepted notification left unread at %d, want a position after %d", got, unread)
	}
}

func TestNestedShellCompletionAudience(t *testing.T) {
	gate := filepath.Join(t.TempDir(), "end-parent-turn")
	s, c, fromParent := claudeReporting(t, `finish_turn() {
  printf '{"type":"result","subtype":"success","result":"%s"}\n' "$1"
  echo '{"type":"system","subtype":"session_state_changed","state":"idle"}'
}
`+takePrompt+"while [ ! -e '"+gate+"' ]; do sleep 0.05; done\n"+`finish_turn 'parent turn'
`+takePrompt+`finish_turn 'user turn'
`+takePrompt+takePrompt+`finish_turn 'nested reply'
exec cat >/dev/null
`)
	const child, parent = "child", "parent-session"
	c.call("session/configure", map[string]string{"session_id": child, "permission_mode": "yolo"})
	fromParent.messageChild(child, "work")
	c.update(child, "prompt")
	m := attachRunning(t, s, child)
	outer := backgroundShell(t, m, "exec sleep 600")
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	reportsTaken(t, c, parent, map[string]int{child: 1})
	c.update(child, "result")
	c.idle(child)

	sendUserPrompt(t, c, child, "intervening")
	c.update(child, "result")
	c.idle(child)

	c.call("session/stop_process", map[string]string{"session_id": child, "process_id": outer})
	completionUpdate(c, child, "prompt", outer)
	nested := backgroundShell(t, m, "true")
	completionUpdate(c, child, "prompt", nested)
	reports := slices.Concat(reportPrompts(reportsTaken(t, c, parent, map[string]int{child: 1}))...)
	if len(reports) != 1 || reports[0].Text != "nested reply" {
		t.Fatalf("parent took reports %+v", reports)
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
		row := shellResult(t, m, "shell", map[string]any{"command": "echo $$; exec sleep 60", "description": "Print PID and wait", "background": true}, false)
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
	fast := shellResult(t, m, "shell", map[string]any{"command": "true", "description": "Exit immediately"}, false)
	sess.post(func() { sess.promote(sess.findProcess(fast["process_id"].(string))) })
	// Hold the command open; now deliver the same timer event before exit.
	rid := m.send("tools/call", map[string]any{"name": "shell", "arguments": map[string]any{"command": "cat", "description": "Read input", "stdin": true}})
	var pid string
	c.next(func(msg message) bool {
		if msg.Method != "session/update" || msg.sessionID() != id {
			return false
		}
		var data struct{ Processes []processRow }
		json.Unmarshal(msg.Params, &data)
		for _, p := range data.Processes {
			if p.Command == "cat" && p.State == "waiting" {
				if p.Description != "Read input" {
					t.Fatal(p)
				}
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
	for _, raw := range []string{`{"command":"true"}`, `{"command":"true","description":null}`, `{"command":"true","description":""}`, `{"command":"true","description":" \t\n"}`} {
		if _, err := parseShell("shell", json.RawMessage(raw)); err == nil || !strings.Contains(err.Error(), "description") {
			t.Errorf("%s: want description error, got %v", raw, err)
		}
	}
	for _, raw := range []string{`{"action":"list","process_id":"x"}`, `{"action":"read","process_id":"x","text":""}`, `{"action":"stop","process_id":"x","close_stdin":false}`, `{"action":"write","process_id":"x","text":""}`, `{"action":"write","process_id":"x","text":null,"close_stdin":true}`, `null`} {
		if _, err := parseShell("shell_process", json.RawMessage(raw)); err == nil {
			t.Error(raw)
		}
	}
}
