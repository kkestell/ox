package pi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
)

// toolCallTitle titles the input dialog in which Ox's extension asks about a
// tool call.
const toolCallTitle = "ox:tool_call"

// usageStatusKey keys the status entry in which Ox's extension forwards
// subscription usage.
const usageStatusKey = "ox:usage"

// dialog handles an extension UI request. Ox's extension asks about each tool
// call and forwards subscription usage; any other dialog comes from the
// user's own extensions and is declined, since Ox has no place to show it.
func (a *Agent) dialog(r record) {
	switch r.Method {
	case "input", "select", "confirm", "editor":
		// Pi answers abort only once no dialog is open, and it can open the
		// next call's dialog before it reads the abort.
		if r.Method == "input" && r.Title == "ox:next-input" {
			a.dispatch(r.ID) // immediately releases the hook if stopping
			return
		}
		if a.stopping() {
			a.cancelDialog(r.ID)
			return
		}
		if r.Method == "input" && r.Title == toolCallTitle {
			a.toolCall(r.ID, r.Placeholder)
			return
		}
		a.cancelDialog(r.ID)
		a.onError(fmt.Errorf("declined a %s dialog from a Pi extension: %s", r.Method, r.Title))
	case "setStatus":
		if r.StatusKey == usageStatusKey {
			a.usageStatus(r.StatusText)
		}
	case "notify":
		var text string
		if r.NotifyType == "error" && json.Unmarshal(r.Message, &text) == nil {
			a.onError(fmt.Errorf("pi extension: %s", text))
		}
	}
}

// usageStatus publishes the subscription usage Ox's extension forwards when
// it has windows Ox can show and differs from the usage last published.
func (a *Agent) usageStatus(text string) {
	var status usageStatus
	if err := json.Unmarshal([]byte(text), &status); err != nil {
		a.onError(fmt.Errorf("read Pi subscription usage %q: %w", text, err))
		return
	}
	windows := status.windows()
	if len(windows) == 0 {
		return
	}
	update := agent.UsageUpdate(windows)
	if slices.Equal(update.Usage, a.usage) {
		return
	}
	a.usage = update.Usage
	a.publish(update)
}

// toolCall routes the call Ox's extension asks about in the dialog id. Ox
// tools pass through to oxd; native calls follow the session's permission mode.
func (a *Agent) toolCall(id, request string) {
	var call struct {
		ToolName string          `json:"tool_name"`
		Input    json.RawMessage `json:"input"`
	}
	if err := json.Unmarshal([]byte(request), &call); err != nil {
		a.broke(fmt.Sprintf("a tool call request %q: %v", request, err))
		return
	}
	approval := agent.Approval{RequestID: id, ToolName: call.ToolName, Request: json.RawMessage(request)}
	var route autocheck.Call
	switch {
	case call.ToolName == agent.AskUserQuestion:
		route = autocheck.Question
	case a.approved[call.ToolName]:
		route = autocheck.Approved
	default:
		route = nativeCall(call.ToolName, call.Input)
	}
	if autocheck.Route(a.settings.PermissionMode, route.From(a.launch), a.directory) == autocheck.Run {
		a.allow(id)
	} else {
		a.approvals.Ask(approval)
	}
}

func nativeCall(name string, input json.RawMessage) autocheck.Call {
	var file struct {
		Path    string `json:"path"`
		Pattern string `json:"pattern"`
		Glob    string `json:"glob"`
	}
	_ = json.Unmarshal(input, &file)
	path := nativePath(file.Path)
	switch name {
	case "read", "ls":
		return autocheck.ReadOnly(path, "")
	case "find":
		return autocheck.ReadOnly(path, file.Pattern)
	case "grep":
		return autocheck.ReadOnly(path, file.Glob)
	case "write", "edit":
		return autocheck.Write(path)
	default:
		return autocheck.Other
	}
}

// Pi strips @ and converts file URLs with Node's fileURLToPath. Unlike
// net/url, Node treats backslashes as separators and ignores URL whitespace
// and fragments before decoding the path.
func nativePath(path string) string {
	path = strings.TrimPrefix(path, "@")
	if !strings.HasPrefix(path, "file://") {
		return path
	}
	path = strings.NewReplacer(`\`, "/", "\t", "", "\r", "", "\n", "").Replace(path)
	path, _, _ = strings.Cut(strings.TrimRight(path, " "), "#")
	u, err := url.Parse(path)
	if err != nil {
		return ""
	}
	return u.Path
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

func (a *Agent) releaseBoundary(id string) bool {
	if id != "" {
		if err := a.stdin.Encode(map[string]any{"type": "extension_ui_response", "id": id, "value": ""}); err != nil {
			a.giveUp("answer Pi input boundary: " + err.Error())
			return false
		}
	}
	return true
}

func (a *Agent) allow(id string) {
	a.answer(id, map[string]any{"value": `{"behavior":"allow"}`})
}

func (a *Agent) cancelDialog(id string) {
	a.answer(id, map[string]any{"cancelled": true})
}

// Approve answers a pending call. Allow runs it with the response's
// updatedInput, or as the model wrote it; deny tells the model the user's
// message, and the run goes on. While the turn is stopping, the answer is
// refused: the interrupt cancels the dialog once Pi clears its queue.
func (a *Agent) Approve(requestID string, response agent.ApprovalResponse) error {
	value, _ := json.Marshal(response) // Allow and Deny always marshal
	err := a.approvals.Answer(requestID, func() error {
		if a.stopping() {
			return errors.New("turn is stopping")
		}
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
