package claude

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
)

func (a *Agent) controlRequest(requestID string, request json.RawMessage) {
	var tool struct {
		Subtype                 string          `json:"subtype"`
		ToolName                string          `json:"tool_name"`
		Input                   json.RawMessage `json:"input"`
		RequiresUserInteraction bool            `json:"requires_user_interaction"`
		ToolUseID               string          `json:"tool_use_id"`
	}
	if json.Unmarshal(request, &tool) == nil && tool.Subtype == "hook_callback" {
		var hook struct {
			SessionCrons *[]json.RawMessage `json:"session_crons"`
		}
		if json.Unmarshal(tool.Input, &hook) == nil || len(tool.Input) == 0 {
			a.stopHook(requestID, hook.SessionCrons)
			return
		}
	}
	if tool.Subtype != "can_use_tool" {
		if err := a.input.Reject(requestID, "Unsupported control request"); err != nil {
			a.onError(fmt.Errorf("reject Claude control request: %w", err))
		}
		return
	}
	if tool.RequiresUserInteraction {
		a.ask(requestID, request)
		return
	}
	if a.settings.PermissionMode == agent.YOLO {
		a.allow(requestID, tool.Input)
		return
	}
	// --allowedTools pre-approves the Ox tools that run without asking, so an
	// Ox tool that reaches here is one that asks.
	if a.settings.PermissionMode != agent.Auto || strings.HasPrefix(tool.ToolName, "mcp__ox__") {
		a.ask(requestID, request)
		return
	}
	switch tool.ToolName {
	case "Bash", "Monitor":
	default:
		a.allow(requestID, tool.Input)
		return
	}
	var shell struct {
		Command     string `json:"command"`
		Description string `json:"description"`
	}
	json.Unmarshal(tool.Input, &shell)
	switch autocheck.Check(shell.Command, a.workspace).Verdict {
	case autocheck.Run:
		a.allow(requestID, tool.Input)
	case autocheck.Ask:
		a.ask(requestID, request)
	case autocheck.Judge:
		a.judge(requestID, request, tool.Input, tool.ToolUseID, autocheck.Action{Tool: tool.ToolName, Command: shell.Command, Description: shell.Description})
	}
}

// allow answers a request allow, echoing its tool's input.
func (a *Agent) allow(requestID string, input json.RawMessage) {
	if len(input) == 0 || input[0] != '{' {
		input = json.RawMessage("{}")
	}
	response, _ := json.Marshal(map[string]any{"behavior": "allow", "updatedInput": input})
	// A failed write means Claude has exited or is exiting; its exit ends the
	// turn.
	if err := a.input.Respond(requestID, json.RawMessage(response)); err != nil {
		a.onError(fmt.Errorf("answer Claude: %w", err))
	}
}

// ask publishes a request as an approval for the user. Claude reports
// requires_action before every request, including those Ox answers itself,
// so the agent reports it only for the requests the user answers.
func (a *Agent) ask(requestID string, request json.RawMessage) {
	a.tracker.Report(agent.StateRequiresAction, "")
	a.approvals = append(a.approvals, agent.Approval{RequestID: requestID, Request: request})
	a.publish(agent.Update{Type: agent.UpdateApproval, RequestID: requestID, Request: request})
}

// judgment is a request the decision model is judging. Canceling it ends the
// model request.
type judgment struct {
	requestID string
	request   json.RawMessage
	input     json.RawMessage
	cancel    context.CancelFunc
}

// judged is the decision model's answer to the request requestID: whether
// its command runs, or the error that kept the model from answering.
type judged struct {
	requestID string
	runs      bool
	err       error
}

// judge asks the decision model about a shell command on its own goroutine,
// which delivers judged. The situation is the session's instruction files,
// read there, and its latest messages and actions before the call
// toolUseID. A history that cannot be read sends the command to the user.
func (a *Agent) judge(requestID string, request, input json.RawMessage, toolUseID string, action autocheck.Action) {
	messages, actions, err := a.recent(toolUseID)
	if err != nil {
		a.onError(fmt.Errorf("read the session's history for Auto: %w", err))
		a.ask(requestID, request)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.judging = append(a.judging, judgment{requestID, request, input, cancel})
	decider, workspace := a.decider, a.workspace
	go func() {
		runs, err := decider.Runs(ctx, autocheck.Situation{
			Instructions: instructions(workspace), Dir: workspace,
			UserMessages: messages, RecentActions: actions, Action: action,
		})
		select {
		case a.events <- judged{requestID, runs, err}:
		case <-a.done:
		}
	}()
}

// judged allows the request the model cleared and sends any other to the
// user. A request no longer judging was withdrawn, and its answer is dropped.
func (a *Agent) judged(j judged) {
	i := slices.IndexFunc(a.judging, func(p judgment) bool { return p.requestID == j.requestID })
	if i < 0 {
		return
	}
	p := a.judging[i]
	p.cancel()
	a.judging = slices.Delete(a.judging, i, i+1)
	if j.runs {
		a.allow(p.requestID, p.input)
		return
	}
	if j.err != nil {
		a.onError(fmt.Errorf("judge a shell command: %w", j.err))
	}
	a.ask(p.requestID, p.request)
}

func (a *Agent) Approve(requestID string, response json.RawMessage) error {
	if !validApprovalResponse(response) {
		return errors.New("response must be an allow or deny permission response")
	}
	if !slices.ContainsFunc(a.approvals, func(p agent.Approval) bool { return p.RequestID == requestID }) {
		return agent.ErrApprovalNotFound
	}
	// A failed write leaves the approval pending until Claude exits, which
	// withdraws it.
	if err := a.input.Respond(requestID, response); err != nil {
		return fmt.Errorf("answer Claude: %w", err)
	}
	a.removeApproval(requestID)
	a.publish(agent.Update{Type: agent.UpdateApprovalAnswered, RequestID: requestID})
	return nil
}

// cancelApproval withdraws a request Claude cancelled, whether it waits on the
// user or on the decision model.
func (a *Agent) cancelApproval(requestID string) {
	if i := slices.IndexFunc(a.judging, func(p judgment) bool { return p.requestID == requestID }); i >= 0 {
		a.judging[i].cancel()
		a.judging = slices.Delete(a.judging, i, i+1)
		return
	}
	if a.removeApproval(requestID) {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: requestID})
	}
}

// removeApproval reports whether requestID was pending.
func (a *Agent) removeApproval(requestID string) bool {
	i := slices.IndexFunc(a.approvals, func(p agent.Approval) bool { return p.RequestID == requestID })
	if i < 0 {
		return false
	}
	a.approvals = slices.Delete(a.approvals, i, i+1)
	return true
}

// withdrawApprovals withdraws every request, at idle or the agent's end: it
// cancels each judgment and tells clients each approval is gone.
func (a *Agent) withdrawApprovals() {
	for _, p := range a.judging {
		p.cancel()
	}
	a.judging = nil
	approvals := a.approvals
	a.approvals = nil
	for _, p := range approvals {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: p.RequestID})
	}
}

func validApprovalResponse(raw json.RawMessage) bool {
	var response struct {
		Behavior           string          `json:"behavior"`
		UpdatedInput       json.RawMessage `json:"updatedInput"`
		UpdatedPermissions json.RawMessage `json:"updatedPermissions"`
		Message            string          `json:"message"`
		Interrupt          bool            `json:"interrupt"`
		ToolUseID          string          `json:"toolUseID"`
	}
	if json.Unmarshal(raw, &response) != nil || (response.Behavior != "allow" && response.Behavior != "deny") {
		return false
	}
	return (len(response.UpdatedInput) == 0 || response.UpdatedInput[0] == '{') &&
		(len(response.UpdatedPermissions) == 0 || response.UpdatedPermissions[0] == '[')
}
