package pi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
)

// toolCallTitle titles the input dialog in which Ox's extension asks about a
// tool call.
const toolCallTitle = "ox:tool_call"

// dialog handles an extension UI request. Ox's extension asks about each tool
// call; any other dialog comes from the user's own extensions and is
// declined, since Ox has no place to show it.
func (a *Agent) dialog(r record) {
	switch r.Method {
	case "input", "select", "confirm", "editor":
		// Pi answers abort only once no dialog is open, and it can open the
		// next call's dialog before it reads the abort.
		if _, stopping := a.phase.(*interrupting); stopping {
			a.cancelDialog(r.ID)
			return
		}
		if r.Method == "input" && r.Title == toolCallTitle {
			a.toolCall(r.ID, r.Placeholder)
			return
		}
		a.cancelDialog(r.ID)
		a.onError(fmt.Errorf("declined a %s dialog from a Pi extension: %s", r.Method, r.Title))
	case "notify":
		var text string
		if r.NotifyType == "error" && json.Unmarshal(r.Message, &text) == nil {
			a.onError(fmt.Errorf("Pi extension: %s", text))
		}
	}
}

// toolCall routes the call Ox's extension asks about in the dialog id with
// autocheck.Route. Ox's approved tools and Pi's read-only tools are approved.
func (a *Agent) toolCall(id, request string) {
	var call struct {
		ToolName  string          `json:"tool_name"`
		ToolUseID string          `json:"tool_use_id"`
		Input     json.RawMessage `json:"input"`
	}
	if err := json.Unmarshal([]byte(request), &call); err != nil {
		a.broke(fmt.Sprintf("a tool call request %q: %v", request, err))
		return
	}
	var shell struct {
		Command string `json:"command"`
	}
	route := autocheck.Other
	switch {
	case a.approved[call.ToolName]:
		route = autocheck.Approved
	case strings.HasPrefix(call.ToolName, a.oxToolPrefix):
		route = autocheck.OxTool
	case call.ToolName == "bash":
		json.Unmarshal(call.Input, &shell)
		route = autocheck.Shell(shell.Command)
	}
	switch autocheck.Route(a.settings.PermissionMode, route, a.workspace) {
	case autocheck.Run:
		a.allow(id)
	case autocheck.Ask:
		a.approvals.Ask(id, json.RawMessage(request))
	case autocheck.Judge:
		a.judge(id, json.RawMessage(request), call.ToolUseID, autocheck.Action{Tool: call.ToolName, Command: shell.Command})
	}
}

// answer writes the dialog id's answer. A failed write means Pi has exited or
// is exiting; its exit ends the turn.
func (a *Agent) answer(id string, response map[string]any) {
	response["type"] = "extension_ui_response"
	response["id"] = id
	if err := a.stdin.Encode(response); err != nil {
		a.onError(fmt.Errorf("answer Pi: %w", err))
	}
}

func (a *Agent) allow(id string) {
	a.answer(id, map[string]any{"value": `{"behavior":"allow"}`})
}

func (a *Agent) cancelDialog(id string) {
	a.answer(id, map[string]any{"cancelled": true})
}

// judge asks the decision model about a shell command. The situation is the
// instruction files Pi loads for the session, read on the model's goroutine,
// and its latest messages and actions before the call toolUseID. A history
// that cannot be read sends the command to the user.
func (a *Agent) judge(id string, request json.RawMessage, toolUseID string, action autocheck.Action) {
	messages, actions, err := a.recent(toolUseID)
	if err != nil {
		a.onError(fmt.Errorf("read the session's history for Auto: %w", err))
		a.approvals.Ask(id, request)
		return
	}
	decider, workspace := a.decider, a.workspace
	a.approvals.Judge(id, request, func() { a.allow(id) }, func(ctx context.Context) (bool, error) {
		return decider.Runs(ctx, autocheck.Situation{
			Instructions: instructions(workspace), Dir: workspace,
			UserMessages: messages, RecentActions: actions, Action: action,
		})
	})
}

// Approve answers a pending call. Allow runs it as the model wrote it; deny
// tells the model the user's message, and the run goes on.
func (a *Agent) Approve(requestID string, raw json.RawMessage) error {
	var response struct {
		Behavior string `json:"behavior"`
		Message  string `json:"message"`
	}
	if json.Unmarshal(raw, &response) != nil || (response.Behavior != "allow" && response.Behavior != "deny") {
		return errors.New("response must be an allow or deny permission response")
	}
	value, _ := json.Marshal(response) // strings always marshal
	err := a.approvals.Answer(requestID, func() error {
		if err := a.stdin.Encode(map[string]any{"type": "extension_ui_response", "id": requestID, "value": string(value)}); err != nil {
			return fmt.Errorf("answer Pi: %w", err)
		}
		return nil
	})
	if err == nil && a.approvals.Len() == 0 {
		a.tracker.Report(agent.StateRunning, "")
	}
	return err
}

// contextFiles are the names of a directory's instruction file, in the order
// Pi takes the first one present.
var contextFiles = []string{"AGENTS.override.md", "AGENTS.md", "CLAUDE.md"}

// instructions is the text of the instruction files Pi loads for a session
// in dir, each under its path: the agent directory's, then each directory's
// from / down to dir. A file that cannot be read is left out.
func instructions(dir string) string {
	agentDir := os.Getenv("PI_CODING_AGENT_DIR")
	if agentDir == "" {
		home, _ := os.UserHomeDir()
		agentDir = filepath.Join(home, ".pi", "agent")
	}
	dirs := []string{agentDir}
	var path []string
	for d := filepath.Clean(dir); ; d = filepath.Dir(d) {
		path = append([]string{d}, path...)
		if d == filepath.Dir(d) {
			break
		}
	}
	var b strings.Builder
	for _, d := range append(dirs, path...) {
		for _, name := range contextFiles {
			file := filepath.Join(d, name)
			if data, err := os.ReadFile(file); err == nil {
				fmt.Fprintf(&b, "Contents of %s:\n\n%s\n\n", file, data)
				break
			}
		}
	}
	return strings.TrimSpace(b.String())
}
