package server

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/store"
)

func TestHistoryMergesTextAndKeepsConversation(t *testing.T) {
	st := openStore(t)
	storeParked(t, st, "/w", &store.Session{ID: "s"})
	h := &history{store: st, sessionID: "s"}
	replyStarted := time.Date(2026, 11, 18, 12, 0, 1, 0, time.UTC)
	for _, u := range []agent.Update{
		{MessageID: "p", Type: "prompt", Text: "hi"},
		{MessageID: "p", Type: "state", State: "running"},
		{MessageID: "p", Type: "reasoning_delta", Text: "Greet "},
		{MessageID: "p", Type: "reasoning_delta", Text: "them."},
		{MessageID: "p", Type: "text_delta", Text: "hel", Time: replyStarted},
		{MessageID: "p", Type: "state", State: "requires_action"},
		{MessageID: "p", Type: "text_delta", Text: "lo", Time: replyStarted.Add(time.Second)},
	} {
		h.record(u, false)
	}
	// A fresh history reads only what reached the store, as after oxd is
	// killed mid-reply.
	entries, err := (&history{store: st, sessionID: "s"}).entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 || entries[1].Text != "Greet them." || entries[2].Text != "hello" || !entries[2].Time.Equal(replyStarted) {
		t.Fatalf("history mid-reply lacks the reply text so far, timed by its first fragment: %+v", entries)
	}

	resets := time.Date(2026, 11, 18, 17, 0, 0, 0, time.UTC)
	h.record(agent.Update{MessageID: "p", Type: "usage", Usage: []agent.UsageWindow{{IntervalSeconds: 18000, UsedPercent: 12.5, ResetsAt: resets}, {IntervalSeconds: 604800, UsedPercent: 40, ResetsAt: resets.Add(72 * time.Hour)}}}, false)
	h.record(agent.Update{MessageID: "p", Type: "context", Context: &agent.ContextUsage{Tokens: 60000, Window: 200000}}, false)
	h.record(agent.Update{MessageID: "p", Type: "result", Result: &agent.Result{Text: "hello"}}, true)
	h.record(agent.Update{MessageID: "p", Type: "state", State: "idle"}, false)
	h.record(agent.Update{Type: "text_delta", Text: "tick"}, false)
	h.record(agent.Update{MessageID: "q", Type: "text_delta", Text: "tock"}, false)
	h.record(agent.Update{MessageID: "q", Type: "reasoning_delta", Text: "hm"}, false)
	h.record(agent.Update{Type: "parked"}, false)
	// A fresh history reads only what reached the store, as after a restart.
	if entries, err = (&history{store: st, sessionID: "s"}).entries(); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range entries {
		got = append(got, e.Type+":"+e.Text)
	}
	if strings.Join(got, ",") != "prompt:hi,reasoning_delta:Greet them.,text_delta:hello,usage:,context:,result:,text_delta:tick,text_delta:tock,reasoning_delta:hm,parked:" {
		t.Fatalf("unexpected history: %v", got)
	}
	if u := entries[3].Usage; len(u) != 2 || u[0].IntervalSeconds != 18000 || u[0].UsedPercent != 12.5 || !u[0].ResetsAt.Equal(resets) ||
		u[1].IntervalSeconds != 604800 || u[1].UsedPercent != 40 || !u[1].ResetsAt.Equal(resets.Add(72*time.Hour)) {
		t.Fatalf("usage windows did not survive the restart: %+v", u)
	}
	if c := entries[4].Context; c == nil || *c != (agent.ContextUsage{Tokens: 60000, Window: 200000}) {
		t.Fatalf("the context did not survive the restart: %+v", c)
	}
}

func TestHistoryJoinsInterleavedFragments(t *testing.T) {
	st := openStore(t)
	storeParked(t, st, "/w", &store.Session{ID: "s"})
	h := &history{store: st, sessionID: "s"}
	fragment := func(second int64, kind, id, text string) agent.Update {
		return agent.Update{Time: time.Unix(second, 0).UTC(), Type: kind, MessageID: id, Text: text}
	}
	const text, reasoning = agent.UpdateTextDelta, agent.UpdateReasoningDelta
	for _, u := range []agent.Update{
		fragment(1, text, "a", "a1"),
		fragment(2, text, "a", "a2"),
		fragment(3, text, "b", "b1"),
		fragment(4, text, "b", "b2"),
		fragment(5, reasoning, "a", "ar1"),
		fragment(6, reasoning, "a", "ar2"),
		fragment(7, reasoning, "b", "br1"),
		fragment(8, text, "b", ""),
		fragment(9, text, "b", "b3"),
		fragment(10, text, "a", "a3"),
		fragment(11, text, "a", "a4"),
		fragment(12, text, "a", "a5"),
	} {
		h.record(u, false)
	}
	got, err := h.entries()
	if err != nil {
		t.Fatal(err)
	}
	want := []agent.Update{
		fragment(1, text, "a", "a1a2"),
		fragment(3, text, "b", "b1b2"),
		fragment(5, reasoning, "a", "ar1ar2"),
		fragment(7, reasoning, "b", "br1"),
		fragment(8, text, "b", "b3"),
		fragment(10, text, "a", "a3a4a5"),
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("entries = %+v, want %+v", got, want)
	}
}

// A process whose end the history does not record, as when oxd itself was
// killed, is recorded as ended once, when the session next loads.
func TestUnrecordedEndIsRecordedAtLoad(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	storeParked(t, st, dir, &store.Session{ID: "s"})
	h := &history{store: st, sessionID: "s"}
	h.record(agent.Update{MessageID: "p", Type: "prompt", Text: "hi"}, false)
	h.record(agent.Update{MessageID: "p", Type: "tool_use", ToolUseID: "t", ToolName: "Bash"}, false)
	for range 2 {
		s, err := newServer(st, &config.Config{}, 0, nil, MCP{})
		if err != nil {
			t.Fatal(err)
		}
		entries, err := h.entries()
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, e := range entries {
			got = append(got, e.Type)
		}
		if strings.Join(got, ",") != "prompt,tool_use,parked" {
			t.Fatalf("unexpected history: %v", got)
		}
		s.Close()
	}
}

// Auto's decision model sees the session's latest messages, including one
// from another session under its heading, and its latest actions before the
// judged call, leaving out read-only and native file tools.
func TestHistoryRecent(t *testing.T) {
	st := openStore(t)
	storeParked(t, st, "/w", &store.Session{ID: "s"})
	h := &history{store: st, sessionID: "s"}
	bash := func(id, command string) agent.Update {
		return agent.Update{Type: "tool_use", ToolUseID: id, ToolName: "Bash", Input: json.RawMessage(`{"command":"` + command + `"}`)}
	}
	for _, u := range []agent.Update{
		{Type: "prompt", Text: "first"},
		bash("t1", "echo one"),
		{Type: "prompt", Text: "second"},
		{Type: "prompt", Text: "review this", From: "other", FromLabel: "Planner"},
		{Type: "prompt", Reports: []agent.Report{{From: "child", Text: "done"}}},
		bash("t2", "echo two"),
		{Type: "tool_use", ToolUseID: "t3", ToolName: "Read", Input: json.RawMessage(`{"file_path":"x"}`)},
		{Type: "tool_use", ToolUseID: "t4", ToolName: "Edit", Input: json.RawMessage(`{"file_path":"x"}`)},
		bash("t5", "echo five"),
		bash("t6", "echo six"),
		bash("t7", "echo seven"),
		{Type: "prompt", Text: "third"},
		{Type: "prompt", Text: "build output, not a user instruction", ShellCompletion: &agent.ShellCompletion{ProcessID: "p", Output: "build output"}},
		bash("judged", "rm -rf build"),
		bash("t8", "echo eight"),
	} {
		h.record(u, false)
	}
	messages, actions, err := h.recent("judged")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"second", "Message from Ox session other (\"Planner\"):\n\nreview this", "third"}
	if !slices.Equal(messages, want) {
		t.Fatalf("messages = %q, want %q", messages, want)
	}
	want = []string{"Bash: echo one", "Bash: echo two", "Bash: echo five", "Bash: echo six", "Bash: echo seven"}
	if !slices.Equal(actions, want) {
		t.Fatalf("actions before the judged call = %q, want %q", actions, want)
	}
	want = []string{"Bash: echo five", "Bash: echo six", "Bash: echo seven", "Bash: rm -rf build", "Bash: echo eight"}
	if _, actions, _ = h.recent("unrecorded"); !slices.Equal(actions, want) {
		t.Fatalf("an unrecorded call's actions are not the latest: %q", actions)
	}

	// Tool inputs with <, >, and & survive storage and history preparation
	// without Go's HTML escaping reaching Auto's recent actions.
	h.record(agent.Update{Type: "tool_use", ToolUseID: "t9", ToolName: "mcp__ox__send_message", Input: json.RawMessage(`{"to":"a","text":"a < b && c > d"}`)}, false)
	h.record(agent.Update{Type: "tool_use", ToolUseID: "t10", ToolName: "mcp__ox__send_message", Input: json.RawMessage(`{"to":"b","text":"x \u003c y \u0026\u0026 z \u003e w"}`)}, false)
	_, actions, err = h.recent("")
	if err != nil {
		t.Fatal(err)
	}
	want = []string{
		"Bash: echo seven",
		"Bash: rm -rf build",
		"Bash: echo eight",
		`mcp__ox__send_message: {"to":"a","text":"a < b && c > d"}`,
		`mcp__ox__send_message: {"to":"b","text":"x < y && z > w"}`,
	}
	if !slices.Equal(actions, want) {
		t.Fatalf("actions with punctuation = %q, want %q", actions, want)
	}
}
