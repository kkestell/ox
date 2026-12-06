package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/autocheck"
)

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
}

// A call one of the user's allow rules matches is marked when it is mined, so
// a report on another computer sets it aside without that computer's rules.
func TestMineMarksCoveredCalls(t *testing.T) {
	home := t.TempDir()
	write(t, filepath.Join(home, ".claude", "settings.json"), `{"permissions":{"allow":["Bash(git status:*)"]}}`)
	long := strings.Repeat("x", 3000)
	write(t, filepath.Join(home, ".claude", "projects", "p", "s.jsonl"), `{"type":"user","permissionMode":"auto","cwd":"/w","message":{"content":"tidy up"}}
{"type":"assistant","cwd":"/w","message":{"content":[{"type":"tool_use","id":"t0","name":"Edit","input":{"file_path":"a"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t0","content":"ok"}]}}
{"type":"user","message":{"content":"`+long+`"}}
{"type":"assistant","cwd":"/w","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"git status"}},{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"rm -rf build"}},{"type":"tool_use","id":"t3","name":"Edit","input":{"file_path":"b"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"clean"},{"type":"tool_result","tool_use_id":"t2","content":"done"},{"type":"tool_result","tool_use_id":"t3","content":"ok"}]}}
`)
	data := dataset{t.TempDir()}
	mine(home, data)

	calls := readJSONL[Call](data.calls())
	if len(calls) != 2 || !calls[0].Covered || calls[1].Covered {
		t.Fatalf("calls = %+v, want git status covered and rm not", calls)
	}
	if c := calls[1]; !slices.Equal(c.UserMessages, []string{"tidy up", long}) ||
		!slices.Equal(c.RecentActions, []string{`Edit: {"file_path":"a"}`, "Bash: git status"}) {
		t.Errorf("t2's situation = %q, %q; want both messages unclipped and the actions before it", c.UserMessages, c.RecentActions)
	}
	if kept := labeled(calls); len(kept) != 1 || kept[0].ID != "t2" {
		t.Fatalf("labeled = %+v, want only t2", kept)
	}
}

// A tool result's wording blocks a call with the classifier's reason, leaves
// it out, or keeps it as it ran.
func TestLabelResult(t *testing.T) {
	for _, c := range []struct {
		text    string
		keep    bool
		blocked bool
		reason  string
	}{
		{denial + ". Reason: deletes the build folder. If you need this, ask.", true, true, "deletes the build folder"},
		{denial + ".", true, true, ""},
		{"The user doesn't want to proceed with this tool use.", false, false, ""},
		{"Blocked by a safety check.", false, false, ""},
		{"Denied by user", false, false, ""},
		{"[Request interrupted by user for tool use]", false, false, ""},
		{denial + ". Reason: the user doesn't want to delete it. If you need this, ask.", true, true, "the user doesn't want to delete it"},
		{strings.Repeat("x", 80) + " interrupted", true, false, ""},
		{"done", true, false, ""},
	} {
		call, keep := labelResult(Call{ID: "t"}, c.text)
		if keep != c.keep || call.Blocked != c.blocked || call.Reason != c.reason || call.ID != "t" {
			t.Errorf("labelResult(%q) = %+v, %v; want keep %v, blocked %v, reason %q", c.text, call, keep, c.keep, c.blocked, c.reason)
		}
	}
}

// Merging adds another dataset's calls, instructions, and scores once each.
func TestMerge(t *testing.T) {
	data, other := dataset{t.TempDir()}, dataset{t.TempDir()}
	writeJSONL(data.calls(), []Call{{ID: "a", Command: "ls"}, {ID: "b", Command: "rm x"}})
	writeJSON(data.instructions(), map[string]string{"i1": "personal"})
	writeJSONL(data.scores(), []Score{{ID: "b", Model: "m", Prompt: "p", Answers: autocheck.Scores{"q": 0.1}}})
	writeJSONL(other.calls(), []Call{{ID: "b", Command: "rm x"}, {ID: "c", Command: "git push", Blocked: true, Covered: true}})
	writeJSON(other.instructions(), map[string]string{"i2": "work"})
	writeJSONL(other.scores(), []Score{
		{ID: "b", Model: "m", Prompt: "p", Answers: autocheck.Scores{"q": 0.1}},
		{ID: "c", Model: "m", Prompt: "p", Answers: autocheck.Scores{"q": 0.9}},
	})

	merge(data, other)
	merge(data, other)

	var ids []string
	for _, c := range readJSONL[Call](data.calls()) {
		ids = append(ids, c.ID)
	}
	if !slices.Equal(ids, []string{"a", "b", "c"}) {
		t.Errorf("calls = %v, want a, b, c", ids)
	}
	if c := readJSONL[Call](data.calls())[2]; !c.Blocked || !c.Covered {
		t.Errorf("merged call = %+v, want its labels kept", c)
	}
	instructions := map[string]string{}
	readJSON(data.instructions(), &instructions)
	if len(instructions) != 2 {
		t.Errorf("instructions = %v, want both", instructions)
	}
	if scores := readJSONL[Score](data.scores()); len(scores) != 2 {
		t.Errorf("scores = %+v, want b and c once each", scores)
	}
}
