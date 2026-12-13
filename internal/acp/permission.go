package acp

import (
	"encoding/json"

	"github.com/kkestell/ox/internal/jsonrpc"
)

func (a *Agent) permission(r record) {
	if _, stopping := a.phase.(*interrupting); stopping {
		a.write(jsonrpc.Success(r.ID, map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}))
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
	kind := "reject_once"
	if a.ext.OxTool(request.ToolCall) {
		kind = "allow_once"
	}
	for _, option := range request.Options {
		if option.Kind == kind {
			a.write(jsonrpc.Success(r.ID, map[string]any{"outcome": map[string]string{"outcome": "selected", "optionId": option.OptionID}}))
			return
		}
	}
	a.broke("permission request did not offer " + kind)
}
