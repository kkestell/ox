package pi

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

// record is one line of Pi's stdout in RPC mode: a command's response, a
// session event, or an extension UI request. Its fields are the union of the
// ones the agent reads.
type record struct {
	Type string `json:"type"`
	ID   string `json:"id"`

	// response
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Error   string          `json:"error"` // also an extension_error's
	Data    json.RawMessage `json:"data"`

	// session events. Message is a message object, or a notify request's
	// text.
	Message               json.RawMessage        `json:"message"`
	AssistantMessageEvent *assistantMessageEvent `json:"assistantMessageEvent"`
	ToolCallID            string                 `json:"toolCallId"`
	ToolName              string                 `json:"toolName"`
	Args                  json.RawMessage        `json:"args"`
	Result                json.RawMessage        `json:"result"`
	IsError               bool                   `json:"isError"`
	ParentToolCallID      string                 `json:"parentToolCallId"`
	Aborted               bool                   `json:"aborted"`

	// extension UI requests and extension_error
	Method        string `json:"method"`
	Title         string `json:"title"`
	Placeholder   string `json:"placeholder"`
	NotifyType    string `json:"notifyType"`
	StatusKey     string `json:"statusKey"`
	StatusText    string `json:"statusText"`
	ExtensionPath string `json:"extensionPath"`
	Event         string `json:"event"`
}

type assistantMessageEvent struct {
	Type         string `json:"type"`
	ContentIndex int    `json:"contentIndex"`
	Delta        string `json:"delta"`
	Content      string `json:"content"`
}

// plainText is a line of Pi's stdout that is not JSON.
type plainText string

// parse reads one line of Pi's stdout.
func parse(line []byte) agent.Event {
	var r record
	if err := json.Unmarshal(line, &r); err != nil {
		return plainText(strings.TrimSpace(string(line)))
	}
	return r
}

// message is a message of Pi's conversation.
type message struct {
	Role         string          `json:"role"`
	Content      json.RawMessage `json:"content"` // a string or content blocks
	StopReason   string          `json:"stopReason"`
	ErrorMessage string          `json:"errorMessage"`
}

// block is a content block of a message or a tool result.
type block struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	Data     []byte `json:"data"` // an image's, base64 on the wire
	MimeType string `json:"mimeType"`
}

func (r record) message() message {
	var m message
	json.Unmarshal(r.Message, &m)
	return m
}

// blocks are content's blocks, or one text block for string content.
func blocks(content json.RawMessage) []block {
	var text string
	if json.Unmarshal(content, &text) == nil {
		return []block{{Type: "text", Text: text}}
	}
	var bs []block
	json.Unmarshal(content, &bs)
	return bs
}

// textOf joins content's text blocks.
func textOf(content json.RawMessage) string {
	var parts []string
	for _, b := range blocks(content) {
		if b.Type == "text" {
			parts = append(parts, b.Text)
		}
	}
	return strings.Join(parts, "")
}

// toolResult is a tool_execution_end's result as Ox publishes it: its text
// blocks joined and its images.
func (r record) toolResult() (string, []agent.Image) {
	var result struct {
		Content json.RawMessage `json:"content"`
	}
	json.Unmarshal(r.Result, &result)
	var parts []string
	var images []agent.Image
	for _, b := range blocks(result.Content) {
		switch {
		case b.Type == "text":
			parts = append(parts, b.Text)
		case b.Type == "image" && agent.IsImageType(b.MimeType):
			images = append(images, agent.Image{MimeType: b.MimeType, Data: b.Data})
		}
	}
	return strings.Join(parts, "\n"), images
}

// state is get_state's data.
type state struct {
	Model *struct {
		Provider string `json:"provider"`
		ID       string `json:"id"`
	} `json:"model"`
	ThinkingLevel string `json:"thinkingLevel"`
	SessionFile   string `json:"sessionFile"`
	MessageCount  int    `json:"messageCount"`
}

// stats is get_session_stats's data. Pi leaves out contextUsage without a
// model or window, and its tokens are null after a compaction until the next
// assistant response.
type stats struct {
	ContextUsage *struct {
		Tokens        *int64 `json:"tokens"`
		ContextWindow int64  `json:"contextWindow"`
	} `json:"contextUsage"`
}

// context is the context usage Pi reports, or nil when it reports none.
func (s stats) context() *agent.ContextUsage {
	u := s.ContextUsage
	if u == nil || u.Tokens == nil || u.ContextWindow <= 0 {
		return nil
	}
	return &agent.ContextUsage{Tokens: *u.Tokens, Window: u.ContextWindow}
}

// usageStatus is a ready status event of the pi-subscription-usage package,
// which Ox's extension forwards. resetsAt is in seconds since the epoch.
type usageStatus struct {
	Windows []struct {
		UsedPercent   float64  `json:"usedPercent"`
		WindowMinutes *float64 `json:"windowMinutes"`
		ResetsAt      *int64   `json:"resetsAt"`
	} `json:"windows"`
}

// windows are the status's windows whose length and reset time are known.
func (s usageStatus) windows() []agent.UsageWindow {
	var windows []agent.UsageWindow
	for _, w := range s.Windows {
		if w.WindowMinutes != nil && *w.WindowMinutes > 0 && w.ResetsAt != nil {
			windows = append(windows, agent.UsageWindow{IntervalSeconds: int64(*w.WindowMinutes * 60), UsedPercent: w.UsedPercent, ResetsAt: time.Unix(*w.ResetsAt, 0)})
		}
	}
	return windows
}

// model is the state's model as Ox names it, provider/id.
func (s state) model() string {
	if s.Model == nil {
		return ""
	}
	return s.Model.Provider + "/" + s.Model.ID
}

// level is the thinking level Pi runs effort at: effort itself, or off for a
// model without effort levels.
func level(effort string) string {
	if effort == "" {
		return "off"
	}
	return effort
}

// effort is the effort Ox shows for the thinking level Pi reports, given the
// effort Ox asked for.
func effort(level, wanted string) string {
	if level == "off" && wanted == "" {
		return ""
	}
	return level
}
