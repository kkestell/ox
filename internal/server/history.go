package server

import (
	"encoding/json"
	"log"
	"slices"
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
func (h *history) record(update agent.Update) int64 {
	switch update.Type {
	case agent.UpdatePrompt, agent.UpdateTextDelta, agent.UpdateReasoningDelta, agent.UpdateToolUse, agent.UpdateToolResult, agent.UpdateResult, agent.UpdateExited, agent.UpdateParked, agent.UpdateUsage:
		return h.append(update)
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
			h.append(agent.Update{Type: agent.UpdateParked, Time: time.Now()})
		}
	}
	if err != nil {
		log.Printf("record session %s history: %v", h.sessionID, err)
	}
}

func (h *history) append(update agent.Update) int64 {
	at := update.Time
	update.Time = time.Time{}
	data, err := json.Marshal(update)
	var position int64
	if err == nil {
		position, err = h.store.AddEvent(h.sessionID, store.Event{CreatedAt: at, Data: data})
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
	for _, e := range events {
		var update agent.Update
		if err := json.Unmarshal(e.Data, &update); err != nil {
			return nil, err
		}
		update.Time = e.CreatedAt
		if n := len(updates); n > 0 && (update.Type == agent.UpdateTextDelta || update.Type == agent.UpdateReasoningDelta) {
			if last := &updates[n-1]; last.Type == update.Type && last.MessageID == update.MessageID {
				last.Text += update.Text
				continue
			}
		}
		updates = append(updates, update)
	}
	return updates, nil
}

// How many of the session's latest messages and actions Auto's decision
// model sees.
const (
	recentMessages = 3
	recentActions  = 5
)

// recent returns, oldest first, the latest messages the session took, with a
// message from another session under its heading, and the latest actions
// autocheck.ActionText keeps from before the tool call toolUseID. A call the
// history does not record, such as a subagent's, takes the latest actions.
func (h *history) recent(toolUseID string) (messages, actions []string, err error) {
	for data, err := range h.store.LatestEvents(h.sessionID, agent.UpdatePrompt) {
		var u agent.Update
		if err == nil {
			err = json.Unmarshal(data, &u)
		}
		if err != nil {
			return nil, nil, err
		}
		if u.Text == "" {
			// Reports, and images alone.
			continue
		}
		text := u.Text
		if u.From != "" {
			text = messageHeading(u.From, u.FromLabel) + ":\n\n" + u.Text
		}
		if messages = append(messages, text); len(messages) == recentMessages {
			break
		}
	}
	found := false
	for data, err := range h.store.LatestEvents(h.sessionID, agent.UpdateToolUse) {
		var u agent.Update
		if err == nil {
			err = json.Unmarshal(data, &u)
		}
		if err != nil {
			return nil, nil, err
		}
		if u.ToolUseID == toolUseID {
			found, actions = true, nil
			continue
		}
		if text, ok := autocheck.ActionText(u.ToolName, u.Input); ok && len(actions) < recentActions {
			actions = append(actions, text)
		}
		if found && len(actions) == recentActions {
			break
		}
	}
	slices.Reverse(messages)
	slices.Reverse(actions)
	return messages, actions, nil
}
