package claude

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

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
		a.approvals.Ask(requestID, request)
		return
	}
	var shell struct {
		Command     string `json:"command"`
		Description string `json:"description"`
	}
	call := autocheck.Other
	switch {
	// --allowedTools pre-approves the Ox tools that run without asking, so an
	// Ox tool that reaches here is one that asks.
	case strings.HasPrefix(tool.ToolName, a.oxToolPrefix):
		call = autocheck.OxTool
	case tool.ToolName == "Bash", tool.ToolName == "Monitor":
		json.Unmarshal(tool.Input, &shell)
		call = autocheck.Shell(shell.Command)
	}
	switch autocheck.Route(a.settings.PermissionMode, call, a.workspace) {
	case autocheck.Run:
		a.allow(requestID, tool.Input)
	case autocheck.Ask:
		a.approvals.Ask(requestID, request)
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

// judge asks the decision model about a shell command. The situation is the
// session's instruction files, read on the model's goroutine, and its latest
// messages and actions before the call toolUseID. A history that cannot be
// read sends the command to the user.
func (a *Agent) judge(requestID string, request, input json.RawMessage, toolUseID string, action autocheck.Action) {
	messages, actions, err := a.recent(toolUseID)
	if err != nil {
		a.onError(fmt.Errorf("read the session's history for Auto: %w", err))
		a.approvals.Ask(requestID, request)
		return
	}
	decider, workspace := a.decider, a.workspace
	a.approvals.Judge(requestID, request, func() { a.allow(requestID, input) }, func(ctx context.Context) (bool, error) {
		return decider.Runs(ctx, autocheck.Situation{
			Instructions: instructions(workspace), Dir: workspace,
			UserMessages: messages, RecentActions: actions, Action: action,
		})
	})
}

// Approve answers a pending request. A failed write leaves the approval
// pending until Claude exits, which withdraws it.
func (a *Agent) Approve(requestID string, response json.RawMessage) error {
	if !validApprovalResponse(response) {
		return errors.New("response must be an allow or deny permission response")
	}
	return a.approvals.Answer(requestID, func() error {
		if err := a.input.Respond(requestID, response); err != nil {
			return fmt.Errorf("answer Claude: %w", err)
		}
		return nil
	})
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
