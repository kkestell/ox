package server

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
)

const (
	pageRunes   = 8000 // the runes of rendered entries and their separators in a page
	toolSummary = 80   // the runes of a tool call's summary
	timeLayout  = "2006-01-02 15:04:05 -0700"
)

// transcriptPage renders history[:end] newest last, walking back from the end
// while the entries fit the page. A page that leaves earlier entries behind
// begins with the cursor that reads them. The first entry the walk takes is
// always included, cut to the page size if it alone exceeds it.
func transcriptPage(history []agent.Update, end int) string {
	failed := map[string]bool{}
	for _, u := range history {
		if u.Type == agent.UpdateToolResult && u.Result != nil && u.Result.IsError {
			failed[u.ToolUseID] = true
		}
	}
	var entries []string // newest first
	used := 0
	for i := end - 1; i >= 0; i-- {
		entry, ok := renderEntry(history[i], failed)
		if !ok {
			continue
		}
		cost := utf8.RuneCountInString(entry)
		if len(entries) > 0 {
			cost += len("\n\n")
		}
		switch {
		case used+cost <= pageRunes:
		case len(entries) == 0:
			entry, cost = cut(entry, pageRunes), pageRunes+1
		default:
			slices.Reverse(entries)
			return fmt.Sprintf("Earlier entries: call read_session with cursor %d.\n\n%s", i+1, strings.Join(entries, "\n\n"))
		}
		entries = append(entries, entry)
		used += cost
	}
	slices.Reverse(entries)
	return strings.Join(entries, "\n\n")
}

// firstRunes is the first n runes of text, and whether it cut any.
func firstRunes(text string, n int) (string, bool) {
	runes := []rune(text)
	if len(runes) <= n {
		return text, false
	}
	return string(runes[:n]), true
}

// cut keeps the first n runes of text, marking the cut with an ellipsis after
// any trailing space is trimmed.
func cut(text string, n int) string {
	if first, long := firstRunes(text, n); long {
		return strings.TrimRightFunc(first, unicode.IsSpace) + "…"
	}
	return text
}

// renderEntry renders a history update as one transcript entry, or reports
// false for an update the transcript leaves out, such as a tool result.
func renderEntry(u agent.Update, failed map[string]bool) (string, bool) {
	when := u.Time.Local().Format(timeLayout)
	switch u.Type {
	case agent.UpdatePrompt:
		if c := u.ShellCompletion; c != nil {
			return fmt.Sprintf("[%s] Shell process %s: %s", when, c.ProcessID, shellJSON(c)), true
		}
		if len(u.Reports) > 0 {
			lines := []string{fmt.Sprintf("[%s] Reports:", when)}
			for _, r := range u.Reports {
				lines = append(lines, fmt.Sprintf("%s (%s): %s", r.FromLabel, r.From, r.Text))
			}
			return strings.Join(lines, "\n"), true
		}
		if u.From != "" {
			return fmt.Sprintf("[%s] Message from %s (%s) [taken %s]: %s", when, u.FromLabel, u.From, u.MessageID, u.Text), true
		}
		text := u.Text
		if len(u.Images) > 0 {
			text = strings.TrimSpace(fmt.Sprintf("%s [images: %d]", text, len(u.Images)))
		}
		return fmt.Sprintf("[%s] User: %s", when, text), true
	case agent.UpdateTextDelta:
		return "Assistant: " + u.Text, true
	case agent.UpdateToolUse:
		entry := "Tool: " + u.ToolName
		if summary := summarize(u.Input); summary != "" {
			entry += " " + summary
		}
		if failed[u.ToolUseID] {
			entry += " (failed)"
		}
		return entry, true
	case agent.UpdateResult:
		if u.Result != nil && u.Result.Interrupted {
			return interruptionNotice(u.Result), true
		}
		if u.Result != nil && u.Result.IsError {
			return "Error: " + u.Result.Text, true
		}
		return "(turn finished)", true
	case agent.UpdateExited:
		return "Exited: " + u.Error, true
	}
	return "", false
}

// summaryFields are the tool inputs that say what a call does, best first.
var summaryFields = []string{"description", "file_path", "path", "command", "pattern", "url", "query"}

// summarize is the first of a tool call's summaryFields that holds text, on
// one line and cut to toolSummary runes, or "" when it has none.
func summarize(input json.RawMessage) string {
	var fields map[string]any
	if json.Unmarshal(input, &fields) != nil {
		return ""
	}
	for _, name := range summaryFields {
		if text, ok := fields[name].(string); ok && strings.TrimSpace(text) != "" {
			return cut(strings.Join(strings.Fields(text), " "), toolSummary)
		}
	}
	return ""
}

// stateLine describes what the history lacks: the session's state, the tools
// it waits on approval for, how many inputs it has not taken, and which of
// those are messages from reader.
func stateLine(snapshot agent.Snapshot, reader string) string {
	state := snapshot.State
	if state == agent.StateRequiresAction {
		state = "waiting for approval"
		names := make([]string, len(snapshot.Approvals))
		for i, a := range snapshot.Approvals {
			names[i] = a.ToolName
		}
		if len(names) > 0 {
			state += ": " + strings.Join(names, ", ")
		}
	}
	if queued := len(snapshot.Queued); queued > 0 {
		state += fmt.Sprintf(", %d queued", queued)
	}
	var waiting []string
	for _, in := range snapshot.Queued {
		if in.From == reader {
			waiting = append(waiting, in.MessageID)
		}
	}
	if len(waiting) > 0 {
		state += "; waiting: " + strings.Join(waiting, ", ")
	}
	return "(" + state + ")"
}
