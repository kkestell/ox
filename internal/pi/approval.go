package pi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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

// toolCall routes the call Ox's extension asks about in the dialog id. Ox's
// approved tools and Pi's read-only tools run. In Manual every other call asks
// the user. In Auto, any other Ox tool asks, a shell command runs, asks, or
// goes to the decision model as autocheck.Check decides, and every other call
// runs. In YOLO every call runs.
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
	switch {
	case a.approved[call.ToolName]:
		a.allow(id)
		return
	case a.settings.PermissionMode == agent.YOLO:
		a.allow(id)
		return
	case a.settings.PermissionMode != agent.Auto, strings.HasPrefix(call.ToolName, "mcp__ox__"):
		a.ask(id, json.RawMessage(request))
		return
	case call.ToolName != "bash":
		a.allow(id)
		return
	}
	var shell struct {
		Command string `json:"command"`
	}
	json.Unmarshal(call.Input, &shell)
	switch autocheck.Check(shell.Command, a.workspace).Verdict {
	case autocheck.Run:
		a.allow(id)
	case autocheck.Ask:
		a.ask(id, json.RawMessage(request))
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

// ask publishes a call as an approval for the user.
func (a *Agent) ask(id string, request json.RawMessage) {
	a.tracker.Report(agent.StateRequiresAction, "")
	a.approvals = append(a.approvals, agent.Approval{RequestID: id, Request: request})
	a.publish(agent.Update{Type: agent.UpdateApproval, RequestID: id, Request: request})
}

// judgment is a call the decision model is judging. Canceling it ends the
// model request.
type judgment struct {
	requestID string
	request   json.RawMessage
	cancel    context.CancelFunc
}

// judged is the decision model's answer about the call in the dialog
// requestID: whether its command runs, or the error that kept the model from
// answering.
type judged struct {
	requestID string
	runs      bool
	err       error
}

// judge asks the decision model about a shell command on its own goroutine,
// which delivers judged. The situation is the instruction files Pi loads for
// the session, read there, and its latest messages and actions before the
// call toolUseID. A history that cannot be read sends the command to the
// user.
func (a *Agent) judge(id string, request json.RawMessage, toolUseID string, action autocheck.Action) {
	messages, actions, err := a.recent(toolUseID)
	if err != nil {
		a.onError(fmt.Errorf("read the session's history for Auto: %w", err))
		a.ask(id, request)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.judging = append(a.judging, judgment{id, request, cancel})
	decider, workspace := a.decider, a.workspace
	go func() {
		runs, err := decider.Runs(ctx, autocheck.Situation{
			Instructions: instructions(workspace), Dir: workspace,
			UserMessages: messages, RecentActions: actions, Action: action,
		})
		select {
		case a.events <- judged{id, runs, err}:
		case <-a.done:
		}
	}()
}

// judged allows the call the model cleared and sends any other to the user. A
// call no longer judging was withdrawn, and its answer is dropped.
func (a *Agent) judged(j judged) {
	i := slices.IndexFunc(a.judging, func(p judgment) bool { return p.requestID == j.requestID })
	if i < 0 {
		return
	}
	p := a.judging[i]
	p.cancel()
	a.judging = slices.Delete(a.judging, i, i+1)
	if j.runs {
		a.allow(p.requestID)
		return
	}
	if j.err != nil {
		a.onError(fmt.Errorf("judge a shell command: %w", j.err))
	}
	a.ask(p.requestID, p.request)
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
	i := slices.IndexFunc(a.approvals, func(p agent.Approval) bool { return p.RequestID == requestID })
	if i < 0 {
		return agent.ErrApprovalNotFound
	}
	value, _ := json.Marshal(response) // strings always marshal
	if err := a.stdin.Encode(map[string]any{"type": "extension_ui_response", "id": requestID, "value": string(value)}); err != nil {
		return fmt.Errorf("answer Pi: %w", err)
	}
	a.approvals = slices.Delete(a.approvals, i, i+1)
	a.publish(agent.Update{Type: agent.UpdateApprovalAnswered, RequestID: requestID})
	if len(a.approvals) == 0 {
		a.tracker.Report(agent.StateRunning, "")
	}
	return nil
}

// withdrawApprovals withdraws every call waiting on the user or the decision
// model, once Pi's run has settled or the agent has ended, when Pi holds no
// dialog open.
func (a *Agent) withdrawApprovals() {
	for _, j := range a.judging {
		j.cancel()
	}
	a.judging = nil
	approvals := a.approvals
	a.approvals = nil
	for _, p := range approvals {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: p.RequestID})
	}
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
