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

// The test releases the command only after the initiating turn has parked.
// A taken completion proves both real MCP discovery and process ownership across parking.
func TestLiveManagedShell(t *testing.T) {
	withLiveFamily(t, func(t *testing.T, harness string, serve serveFamily) {
		t.Helper()
		_, c, _ := serve()
		const id = liveParent
		dir := listed(t, c, id).Directory
		const command = `while [ ! -f release ]; do sleep 0.1; done; printf released > completed; printf released`
		c.call("session/send", map[string]string{"session_id": id, "text": "Use Ox's shell tool exactly once with background=true and command: " + command + ". Finish your turn once started; a test releases it after you park. When Ox sends its completion, just acknowledge it without tools."})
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
				t.Fatal(u.Error)
			case "result":
				if u.Result.IsError {
					t.Fatal(u.Result.Text)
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
		if err := os.WriteFile(filepath.Join(dir, "release"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt" && u.ShellCompletion != nil })
		n := u.ShellCompletion
		if n.ProcessID != snap.Processes[0].ID || n.ExitCode == nil || *n.ExitCode != 0 || n.Output != "released" {
			t.Fatal(n)
		}
		if data, err := os.ReadFile(filepath.Join(dir, "completed")); err != nil || string(data) != "released" {
			t.Fatalf("command effect %q, %v", data, err)
		}
		if r := c.update(id, "result").Result; r.IsError || !r.Quiet {
			t.Fatal(r)
		}
	})
}
