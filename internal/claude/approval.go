package claude

import (
	"encoding/json"
	"fmt"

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
	approval := agent.Approval{RequestID: requestID, ToolName: tool.ToolName, Request: request}
	call := autocheck.Question
	if !tool.RequiresUserInteraction {
		call = fileCall(tool.ToolName, tool.Input)
	}
	if autocheck.Route(a.settings.PermissionMode, call.From(a.launch), a.directory) == autocheck.Run {
		a.allow(requestID, tool.Input)
	} else {
		a.approvals.Ask(approval)
	}
}

func fileCall(name string, input json.RawMessage) autocheck.Call {
	var file struct {
		Path         string `json:"path"`
		FilePath     string `json:"file_path"`
		NotebookPath string `json:"notebook_path"`
		Pattern      string `json:"pattern"`
		Glob         string `json:"glob"`
	}
	_ = json.Unmarshal(input, &file) // Claude validates its tool inputs.
	switch name {
	case "Read":
		return autocheck.Read(file.FilePath, "")
	case "Glob":
		return autocheck.Read(file.Path, file.Pattern)
	case "Grep":
		return autocheck.Read(file.Path, file.Glob)
	case "Write", "Edit":
		return autocheck.Write(file.FilePath)
	case "NotebookEdit":
		return autocheck.Write(file.NotebookPath)
	default:
		return autocheck.Other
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

// Approve answers a pending request. A failed write leaves the approval
// pending until Claude exits, which withdraws it.
func (a *Agent) Approve(requestID string, response agent.ApprovalResponse) error {
	return a.approvals.Answer(requestID, func() error {
		if allow, ok := response.(agent.Allow); ok && len(allow.UpdatedInput) == 0 {
			return agent.ErrApprovalInputRequired
		}
		encoded, _ := json.Marshal(response) // Allow and Deny always marshal
		if err := a.input.Respond(requestID, json.RawMessage(encoded)); err != nil {
			return fmt.Errorf("answer Claude: %w", err)
		}
		return nil
	})
}
