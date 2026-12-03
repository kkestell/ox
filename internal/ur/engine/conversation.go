package engine

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/kkestell/ox/internal/autocheck"
)

// conversation is the file <dir>/<token>.jsonl, one message per line, whose
// token is the resume token, and its entries.
type conversation struct {
	dir     string
	token   string
	entries []message // exactly the file's entries; only append adds to them
}

// openConversation reads the conversation token names in dir. An empty token
// starts a new conversation, whose file is written with its first entry.
func openConversation(dir, token string) (*conversation, error) {
	if token == "" {
		return &conversation{dir: dir, token: rand.Text()}, nil
	}
	c := &conversation{dir: dir, token: token}
	f, err := os.Open(c.path())
	if err != nil {
		return nil, err
	}
	defer f.Close()
	decoder := json.NewDecoder(f)
	for {
		var m message
		err := decoder.Decode(&m)
		if errors.Is(err, io.EOF) {
			return c, nil
		}
		if err != nil {
			return nil, err
		}
		c.entries = append(c.entries, m)
	}
}

func (c *conversation) path() string {
	return filepath.Join(c.dir, c.token+".jsonl")
}

// append writes m to the file, then adds it to entries.
func (c *conversation) append(m message) error {
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(c.path(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	data, _ := json.Marshal(m) // strings always marshal
	_, err = f.Write(append(data, '\n'))
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	c.entries = append(c.entries, m)
	return nil
}

// stopped answers a call whose command did not finish: an interrupt, a stop,
// or oxd exiting during it.
const stopped = "The user stopped this command before it finished."

// imagesReturned is the text of the user message that carries tool results'
// images.
const imagesReturned = "These are the images view_image returned above, in the order of its calls."

// messages is the conversation as a request sends it. Each run of assistant
// entries, the deltas, reasoning, and tool calls of one response, joins into
// one message, and each call left without a tool entry before the next user
// entry is answered with stopped. Not every provider shows a model the images
// in a tool message, so each tool message is sent as text, and the images of a
// run of tool messages follow it in one user message, in call order, before
// the next message or at the end. Reasoning models need the current turn's
// reasoning back in its tool loop, so the reasoning of the entries from
// turnStart on stays, and earlier turns' reasoning is left out. The messages'
// reasoning details and tool calls are fresh slices, so the merge never writes
// into entries.
func (c *conversation) messages(turnStart int) []message {
	var merged []message
	var open []string   // IDs of the latest response's calls without a tool entry
	var images []string // images of the tool messages since the last other message
	flush := func() {
		if len(images) > 0 {
			merged = append(merged, message{Role: "user", Content: content{Text: imagesReturned, Images: images}})
			images = nil
		}
	}
	for i, m := range c.entries {
		var reasoning []reasoningDetail
		if i >= turnStart {
			reasoning = m.ReasoningDetails
		}
		m.ReasoningDetails = appendReasoning(nil, reasoning)
		m.ToolCalls = slices.Clone(m.ToolCalls)
		last := len(merged) - 1
		switch {
		case m.Role == "assistant" && last >= 0 && merged[last].Role == "assistant":
			merged[last].Content.Text += m.Content.Text
			merged[last].ReasoningDetails = appendReasoning(merged[last].ReasoningDetails, m.ReasoningDetails)
			merged[last].ToolCalls = append(merged[last].ToolCalls, m.ToolCalls...)
		case m.Role == "tool":
			open = slices.DeleteFunc(open, func(id string) bool { return id == m.ToolCallID })
			images = append(images, m.Content.Images...)
			m.Content.Images = nil
			merged = append(merged, m)
		default:
			if m.Role == "user" {
				for _, id := range open {
					merged = append(merged, message{Role: "tool", ToolCallID: id, Content: content{Text: stopped}})
				}
				open = nil
			}
			flush()
			merged = append(merged, m)
		}
		for _, call := range m.ToolCalls {
			open = append(open, call.ID)
		}
	}
	flush()
	return merged
}

// reply is the text of the trailing run of assistant entries, the last
// response, or empty when the conversation does not end with one.
func (c *conversation) reply() string {
	start := len(c.entries)
	for start > 0 && c.entries[start-1].Role == "assistant" {
		start--
	}
	var text strings.Builder
	for _, m := range c.entries[start:] {
		text.WriteString(m.Content.Text)
	}
	return text.String()
}

// How many of the conversation's latest user messages and actions Auto's
// decision model sees.
const (
	recentMessages = 3
	recentActions  = 5
)

// recent returns, oldest first, the text of the latest user entries and the
// latest tool calls before the call id that autocheck.ActionText keeps.
func (c *conversation) recent(id string) (messages, actions []string) {
	var calls []toolCall
	for _, m := range c.entries {
		switch m.Role {
		case "user":
			messages = append(messages, m.Content.Text)
		case "assistant":
			calls = append(calls, m.ToolCalls...)
		}
	}
	if i := slices.IndexFunc(calls, func(call toolCall) bool { return call.ID == id }); i >= 0 {
		calls = calls[:i]
	}
	for _, call := range calls {
		if text, ok := autocheck.ActionText(call.Function.Name, json.RawMessage(call.Function.Arguments)); ok {
			actions = append(actions, text)
		}
	}
	return messages[max(0, len(messages)-recentMessages):], actions[max(0, len(actions)-recentActions):]
}
