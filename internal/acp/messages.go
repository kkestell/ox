package acp

import (
	"encoding/json"
	"strings"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
)

// record is one JSON-RPC request, notification, or reply on stdout.
type record struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *jsonrpc.Error  `json:"error"`
}

type plainText string

func parse(line []byte) agent.Event {
	var r record
	if err := json.Unmarshal(line, &r); err != nil {
		return plainText(strings.TrimSpace(string(line)))
	}
	return r
}

// ToolCall is shared by permission requests and tool updates. Content is an
// array for tools but a single block in a message chunk. Name is nonstandard.
type ToolCall struct {
	ToolCallID string          `json:"toolCallId"`
	Status     string          `json:"status"`
	Name       string          `json:"name"`
	RawInput   json.RawMessage `json:"rawInput"`
	RawOutput  json.RawMessage `json:"rawOutput"`
	Content    json.RawMessage `json:"content"`
}

type sessionUpdate struct {
	SessionID string `json:"sessionId"`
	Update    struct {
		SessionUpdate string `json:"sessionUpdate"`
		MessageID     string `json:"messageId"`
		Used          int64  `json:"used"`
		Size          int64  `json:"size"`
		ToolCall
	} `json:"update"`
}

type block struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func (c ToolCall) resultText() string {
	var items []struct {
		Content block `json:"content"`
	}
	json.Unmarshal(c.Content, &items)
	var parts []string
	for _, item := range items {
		if item.Content.Type == "text" {
			parts = append(parts, item.Content.Text)
		}
	}
	if len(parts) != 0 {
		return strings.Join(parts, "\n")
	}
	var text string
	json.Unmarshal(c.RawOutput, &text)
	return text
}

type configOption struct {
	ID           string `json:"id"`
	Category     string `json:"category"`
	CurrentValue string `json:"currentValue"`
}

type configuration struct {
	SessionID     string         `json:"sessionId"`
	ConfigOptions []configOption `json:"configOptions"`
}

func (c configuration) option(category string) configOption {
	for _, o := range c.ConfigOptions {
		if o.Category == category {
			return o
		}
	}
	return configOption{}
}

type permissionOption struct {
	OptionID string `json:"optionId"`
	Kind     string `json:"kind"`
}
