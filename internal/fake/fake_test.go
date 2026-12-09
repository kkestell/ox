package fake

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

// run starts a fake agent, sends it text, and returns the updates it
// publishes through its turn's result, after the prompt's and without state
// reports.
func run(t *testing.T, text string) []agent.Update {
	t.Helper()
	updates := make(chan agent.Update, 100)
	a, err := Start(agent.Options{OnUpdate: func(u agent.Update) { updates <- u }})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Stop()
	if err := a.Send(agent.Input{MessageID: "m", Text: text, Content: text}); err != nil {
		t.Fatal(err)
	}
	var got []agent.Update
	for {
		select {
		case event := <-a.Events():
			a.Handle(event)
		case u := <-updates:
			switch u.Type {
			case agent.UpdateState, agent.UpdatePromptQueued, agent.UpdatePrompt:
				continue
			}
			got = append(got, u)
			if u.Type == agent.UpdateResult {
				return got
			}
		}
	}
}

func TestPlayPublishesTheScriptsUpdates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "script.jsonl")
	script := `{"type":"text_delta","text":"Reading."}
{"type":"tool_use","tool_use_id":"t1","tool_name":"Read","input":{"file_path":"a.go"}}
{"type":"tool_result","tool_use_id":"t1","result":{"text":"package a","is_error":false}}
`
	if err := os.WriteFile(path, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	got := run(t, "play 0 "+path)
	want := []string{agent.UpdateTextDelta, agent.UpdateToolUse, agent.UpdateToolResult, agent.UpdateResult}
	if len(got) != len(want) {
		t.Fatalf("got %d updates %+v, want types %v", len(got), got, want)
	}
	for i, u := range got {
		if u.Type != want[i] || u.MessageID != "m" {
			t.Errorf("update %d is %s of %q, want %s of the turn", i, u.Type, u.MessageID, want[i])
		}
	}
	if got[1].ToolName != "Read" || got[2].Result.Text != "package a" {
		t.Errorf("tool call %+v and result %+v differ from the script", got[1], got[2])
	}
}

func TestPlayFailsTheTurnForAnInvalidScript(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bad.jsonl")
	if err := os.WriteFile(path, []byte(`{"type":"text_delta","text":"Reading."}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	got := run(t, "play 0 "+path)
	if len(got) != 1 || !got[0].Result.IsError {
		t.Fatalf("got %+v, want one failed result", got)
	}
}

func TestPlayFailsTheTurnForAMissingScript(t *testing.T) {
	got := run(t, "play 0 "+filepath.Join(t.TempDir(), "missing.jsonl"))
	if len(got) != 1 || !got[0].Result.IsError {
		t.Fatalf("got %+v, want one failed result", got)
	}
}
