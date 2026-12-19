package acp

import (
	"encoding/json"
	"reflect"
	"slices"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/jsonrpc"
)

type held struct {
	id            json.RawMessage
	allow, reject string
	question      json.RawMessage // arguments of AskUserQuestion, nil for other tools
}

type answer struct {
	arguments, input json.RawMessage
}

func (a *Agent) cancelPermission(id json.RawMessage) {
	a.write(jsonrpc.Success(id, map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}))
}

func (a *Agent) selectOption(id json.RawMessage, option string) error {
	return a.write(jsonrpc.Success(id, map[string]any{"outcome": map[string]string{"outcome": "selected", "optionId": option}}))
}

func (a *Agent) permission(r record) {
	if _, stopping := a.phase.(*interrupting); stopping || a.turn == nil {
		a.cancelPermission(r.ID)
		return
	}
	var request struct {
		ToolCall ToolCall           `json:"toolCall"`
		Options  []permissionOption `json:"options"`
	}
	if json.Unmarshal(r.Params, &request) != nil {
		a.broke("invalid permission request")
		return
	}
	h := held{id: r.ID}
	for _, option := range request.Options {
		switch option.Kind {
		case "allow_once":
			h.allow = option.OptionID
		case "reject_once":
			h.reject = option.OptionID
		}
	}
	if h.allow == "" || h.reject == "" {
		a.broke("permission request must offer allow_once and reject_once")
		return
	}
	call := request.ToolCall
	if a.ext.OxTool(call) {
		a.selectOption(r.ID, h.allow)
		return
	}
	name, input := a.ext.Tool(call)
	route := autocheck.Question
	if name == agent.AskUserQuestion {
		h.question = input
	} else {
		route = a.ext.Native(name, input)
	}
	if autocheck.Route(a.options.Settings.PermissionMode, route.From(a.options.Workspace), a.options.Directory) == autocheck.Run {
		a.selectOption(r.ID, h.allow)
		return
	}
	id := string(r.ID)
	a.turn.held[id] = h
	raw, _ := json.Marshal(map[string]any{"tool_name": name, "input": input, "tool_use_id": call.ToolCallID})
	a.approvals.Ask(agent.Approval{RequestID: id, ToolName: name, Request: raw})
}

// Approve selects one of the offered options. ACP takes no changed input or
// denial message; Ox's question tool reads the user's answers separately.
func (a *Agent) Approve(requestID string, response agent.ApprovalResponse) error {
	err := a.approvals.Answer(requestID, func() error {
		h := a.turn.held[requestID]
		option := h.reject
		allow, ok := response.(agent.Allow)
		if ok {
			if h.question != nil && len(allow.UpdatedInput) == 0 {
				return agent.ErrApprovalInputRequired
			}
			option = h.allow
		}
		if err := a.selectOption(h.id, option); err != nil {
			return err
		}
		delete(a.turn.held, requestID)
		if ok && h.question != nil {
			a.turn.answers = append(a.turn.answers, answer{h.question, allow.UpdatedInput})
		}
		return nil
	})
	if err == nil && a.approvals.Empty() {
		a.tracker.Report(agent.StateRunning, "")
	}
	return err
}

// TakeAnswers matches by JSON value: ACP and MCP share no call ID, and the
// MCP client can serialize the arguments in a different key order.
func (a *Agent) TakeAnswers(arguments json.RawMessage) (json.RawMessage, bool) {
	var want any
	if a.turn == nil || json.Unmarshal(arguments, &want) != nil {
		return nil, false
	}
	for i, answer := range a.turn.answers {
		var got any
		if json.Unmarshal(answer.arguments, &got) == nil && reflect.DeepEqual(got, want) {
			a.turn.answers = slices.Delete(a.turn.answers, i, i+1)
			return answer.input, true
		}
	}
	return nil, false
}
