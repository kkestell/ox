package server

import (
	"encoding/json"
	"iter"
	"log"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/store"
)

// history is a session's recorded updates. The store is its only copy, so
// every recorded update survives oxd being killed.
type history struct {
	store     *store.Store
	sessionID string
}

// record stores the update when the history keeps its type, and returns its
// history position, or 0 when it is not kept or storing it failed.
func (h *history) record(update agent.Update, marksUnread bool) int64 {
	switch update.Type {
	case agent.UpdatePrompt, agent.UpdateTextDelta, agent.UpdateReasoningDelta, agent.UpdateToolUse, agent.UpdateToolResult, agent.UpdateResult, agent.UpdateExited, agent.UpdateParked, agent.UpdateUsage, agent.UpdateContext:
		return h.append(update, marksUnread)
	}
	return 0
}

// recordEnd records that the session's last process has ended when the
// history does not say so, as after oxd itself exited without stopping it.
func (h *history) recordEnd() {
	last, err := h.store.LastEvent(h.sessionID)
	var update agent.Update
	if err == nil && last != nil {
		if err = json.Unmarshal(last, &update); err == nil && update.Type != agent.UpdateParked {
			h.append(agent.Update{Type: agent.UpdateParked, Time: time.Now()}, false)
		}
	}
	if err != nil {
		log.Printf("record session %s history: %v", h.sessionID, err)
	}
}

func (h *history) append(update agent.Update, marksUnread bool) int64 {
	at := update.Time
	update.Time = time.Time{}
	data, err := json.Marshal(update)
	var position int64
	if err == nil {
		position, err = h.store.AddEvent(h.sessionID, store.Event{CreatedAt: at, Data: data, MarksUnread: marksUnread})
	}
	if err != nil {
		log.Printf("record session %s history: %v", h.sessionID, err)
		return 0
	}
	return position
}

// entries returns the recorded updates, with consecutive text_delta or
// reasoning_delta fragments of one message joined into one timed by its first
// fragment, as a client joins them live.
func (h *history) entries() ([]agent.Update, error) {
	events, err := h.store.Events(h.sessionID)
	if err != nil {
		return nil, err
	}
	updates := make([]agent.Update, 0, len(events))
	var fragments []string
	join := func() {
		if len(fragments) > 0 {
			updates[len(updates)-1].Text = strings.Join(fragments, "")
			clear(fragments)
			fragments = fragments[:0]
		}
	}
	for _, e := range events {
		var update agent.Update
		if err := json.Unmarshal(e.Data, &update); err != nil {
			return nil, err
		}
		update.Time = e.CreatedAt
		if n := len(updates); n > 0 && (update.Type == agent.UpdateTextDelta || update.Type == agent.UpdateReasoningDelta) {
			if last := &updates[n-1]; last.Type == update.Type && last.MessageID == update.MessageID {
				if len(fragments) == 0 {
					fragments = append(fragments, last.Text)
				}
				fragments = append(fragments, update.Text)
				continue
			}
		}
		join()
		updates = append(updates, update)
	}
	join()
	return updates, nil
}

// called reports whether the history records a call of the named tool.
func (h *history) called(toolName string) (bool, error) {
	return h.store.ToolCalled(h.sessionID, toolName)
}

// recent returns, oldest first, the latest messages the session took, with a
// message from another session under its heading, and the latest actions
// before the tool call toolUseID, as autocheck.Recent selects them. A call the
// history does not record, such as a subagent's, takes the latest actions.
// With no toolUseID, Recent looks back only a bounded number of calls.
func (h *history) recent(toolUseID string) (messages, actions []string, err error) {
	return autocheck.Recent(
		latest(h, agent.UpdatePrompt, func(u agent.Update) string {
			if u.ShellCompletion != nil {
				return ""
			}
			if u.From != "" && u.Text != "" {
				return messageHeading(u.From, u.FromLabel) + ":\n\n" + u.Text
			}
			// Reports, and images alone, give "".
			return u.Text
		}),
		latest(h, agent.UpdateToolUse, func(u agent.Update) autocheck.ToolCall {
			return autocheck.ToolCall{ID: u.ToolUseID, Tool: u.ToolName, Input: u.Input}
		}),
		toolUseID,
	)
}

// latest yields f of each recorded update of updateType, newest first.
func latest[T any](h *history, updateType string, f func(agent.Update) T) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		for data, err := range h.store.LatestEvents(h.sessionID, updateType) {
			var u agent.Update
			if err == nil {
				err = json.Unmarshal(data, &u)
			}
			if err != nil {
				var zero T
				yield(zero, err)
				return
			}
			if !yield(f(u), nil) {
				return
			}
		}
	}
}
