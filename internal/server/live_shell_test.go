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
	l := &live{t: t, c: c}
	var toolUseID string
	cards := 0
	l.turn(id, "Use Ox's shell tool exactly once with background=true to run `sh gate.sh`. Finish your turn once started; a test releases it after you park. When Ox sends its completion, just acknowledge it without tools.", func(req liveRequest) any {
		if req.ToolName != liveShell || shellCommand(req.Input) != "sh gate.sh" {
			return agent.Deny{Message: "not needed for this check"}
		}
		cards++
		if cards > 1 {
			return agent.Deny{Message: "gate already requested"}
		}
		toolUseID = req.ToolUseID
		return allow(req)
	})
	var results []string
	calls := liveToolResults(t, c.updates(id), liveShellCall("sh gate.sh"), func(_, u agent.Update) {
		if u.Result.IsError {
			if !strings.Contains(u.Result.Text, "gate already requested") {
				t.Errorf("gate shell failed: %+v", u.Result)
			}
			return
		}
		results = append(results, u.Result.Text)
	})
	if calls != cards {
		t.Fatalf("%d gate calls, %d approval cards", calls, cards)
	}
	if calls == 0 {
		skipNoCall(t, "shell with `sh gate.sh`")
	}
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
	if len(snap.Processes) != 1 || snap.Processes[0].State != "background" || len(results) != 1 || !strings.Contains(results[0], snap.Processes[0].ID) {
		t.Fatalf("parked processes: %+v; tool results %q", snap.Processes, results)
	}
	params := map[string]string{"session_id": id}
	pid := snap.Processes[0].ID
	var second string
	var approval agent.Update
	var held bool
	if stop {
		c.forget(id)
		second = sendUserPrompt(t, c, id, "Use Ox's shell tool to run `touch second`. Finish after that call. If Ox sends a completion, acknowledge it briefly without tools.")
		approval, held = holdLiveShell(t, c, id, "touch second")
	}
	if err := os.WriteFile(filepath.Join(dir, "release"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	queued := completionUpdate(c, id, "prompt_queued", pid)
	if held {
		c.call("session/interrupt", params)
		if u := c.update(id, agent.UpdateApprovalCancelled); u.RequestID != approval.RequestID {
			t.Fatalf("Stop withdrew the wrong approval: %+v", u)
		}
		if u := c.update(id, agent.UpdateResult); u.MessageID != second || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser {
			t.Fatalf("Stop did not interrupt the second turn: %+v", u)
		}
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
	if stop && !held {
		skipNoCall(t, "shell with `touch second` to hold the turn for Stop")
	}
}
