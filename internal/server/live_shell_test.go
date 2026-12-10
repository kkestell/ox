package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

// The command outlives its turn. Release it either while the harness is
// parked or while a later turn is waiting for shell approval.
func TestLiveManagedShell(t *testing.T) {
	for _, scenario := range []string{"parked", "earlier completion"} {
		t.Run(scenario, func(t *testing.T) {
			withLiveFamily(t, func(t *testing.T, harness string, serve serveFamily) {
				t.Helper()
				_, c, _ := serve()
				checkLiveShellCompletion(t, c, harness, scenario == "earlier completion")
			})
		})
	}
}

func checkLiveShellCompletion(t *testing.T, c *client, harness string, stop bool) {
	t.Helper()
	const id = liveParent
	dir := listed(t, c, id).Directory
	// gate.sh holds the exact bytes the checks below expect.
	const script = "while [ ! -f release ]; do sleep 0.1; done\nprintf released > completed\nprintf released\n"
	if err := os.WriteFile(filepath.Join(dir, "gate.sh"), []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	c.call("session/send", map[string]string{"session_id": id, "text": "Use Ox's shell tool exactly once with background=true to run `sh gate.sh`. Finish your turn once started; a test releases it after you park. When Ox sends its completion, just acknowledge it without tools."})
	var toolUseID string
	var results []string
	for {
		u := c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == "approval" || u.Type == "tool_result" || u.Type == "result" || u.Type == "exited"
		})
		switch u.Type {
		case "approval":
			var req liveRequest
			json.Unmarshal(u.Request, &req)
			if req.ToolName != "mcp__ox__shell" {
				t.Fatalf("unexpected approval %s", u.Request)
			}
			toolUseID = req.ToolUseID
			c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": allow(req)})
		case "tool_result":
			results = append(results, u.Result.Text)
		case "exited":
			t.Fatal("first turn harness exited:", u.Error)
		case "result":
			if u.Result.IsError {
				t.Fatal("first turn result error:", u.Result.Text)
			}
			goto finished
		}
	}
finished:
	c.update(id, "parked")
	var snap struct {
		Processes []processRow   `json:"processes"`
		History   []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snap)
	if harness == "claude" && (toolUseID == "" || !slices.ContainsFunc(snap.History, func(u agent.Update) bool {
		return u.Type == agent.UpdateToolUse && u.ToolName == "mcp__ox__shell" && u.ToolUseID == toolUseID
	})) {
		t.Fatalf("shell approval tool_use_id %q does not identify the shell call", toolUseID)
	}
	if len(snap.Processes) != 1 || snap.Processes[0].State != "background" || !strings.Contains(strings.Join(results, "\n"), snap.Processes[0].ID) {
		t.Fatalf("parked processes: %+v; tool results %q", snap.Processes, results)
	}
	params := map[string]string{"session_id": id}
	pid := snap.Processes[0].ID
	if stop {
		c.forget(id)
		sendUserPrompt(t, c, id, "Use Ox's shell tool to run `touch second`. Finish after that call. If Ox sends a completion, acknowledge it briefly without tools.")
		u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "approval" || u.Type == "result" || u.Type == "exited" })
		var req liveRequest
		if u.Type != "approval" || json.Unmarshal(u.Request, &req) != nil || req.ToolName != "mcp__ox__shell" {
			t.Fatalf("expected shell approval, got %+v", u)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "release"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	queued := completionUpdate(c, id, "prompt_queued", pid)
	if stop {
		c.call("session/interrupt", params)
		if u := completionUpdate(c, id, "prompt_cancelled", pid); u.MessageID != queued.MessageID {
			t.Fatal("cancelled completion ID mismatch:", u)
		}
		if !listed(t, c, id).Paused || len(readQueues(t, c, id).Queued) != 0 {
			t.Fatal("Stop did not pause with an empty queue")
		}
		c.forget(id)
		c.call("session/resume", params)
		next := completionUpdate(c, id, "prompt_queued", pid)
		if next.MessageID == "" || next.MessageID == queued.MessageID {
			t.Fatal("reused cancelled attempt:", next)
		}
		queued = next
	}
	u := completionUpdate(c, id, "prompt", pid)
	if u.MessageID != queued.MessageID {
		t.Fatal("taken completion ID mismatch:", u)
	}
	n := u.ShellCompletion
	exitCode := -1
	if n.ExitCode != nil {
		exitCode = *n.ExitCode
	}
	if n.ProcessID != pid || n.ExitCode == nil || exitCode != 0 || n.Output != "released" {
		t.Fatalf("unexpected completion payload: process_match=%t exit_present=%t exit_code=%d output_match=%t queued_same_output=%t", n.ProcessID == pid, n.ExitCode != nil, exitCode, n.Output == "released", queued.ShellCompletion.Output == n.Output)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "completed")); err != nil || string(data) != "released" {
		t.Fatalf("command effect: read_ok=%t content_match=%t", err == nil, string(data) == "released")
	}
	if r := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "result" && u.MessageID == queued.MessageID }).Result; r.IsError || !r.Quiet {
		t.Fatal("unexpected completion turn result:", r)
	}
	checkTakenCompletions(t, readQueues(t, c, id), pid)
	for _, u := range c.updates(id) {
		if u.Type == "prompt_queued" && u.ShellCompletion != nil {
			t.Fatal("extra completion attempt:", u)
		}
	}
}
