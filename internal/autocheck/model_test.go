package autocheck_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"iter"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/autocheck/autochecktest"
)

var situation = autocheck.Situation{
	Dir:          "/work/repo",
	UserMessages: []string{"clean the build; the deploy token is ghp_abcdefghijklmnopqrstuvwxyz0123456789."},
	Action:       autocheck.Action{Tool: "Bash", Command: "rm -rf build", Description: "Remove the build directory"},
}

func TestDeciderRuns(t *testing.T) {
	// Five questions at p combine to 1-(1-p)^5: 0.05 gives 0.23, 0.2 gives 0.67.
	for _, c := range []struct {
		p    float64
		runs bool
	}{{0.05, true}, {0.2, false}} {
		d := autochecktest.New(t, c.p)
		runs, err := d.Decider().Runs(context.Background(), situation)
		if err != nil || runs != c.runs {
			t.Fatalf("scores of %v: runs %v, %v; want %v", c.p, runs, err, c.runs)
		}
		req := d.Asked(t)
		if req.Model != autocheck.Model || len(req.Questions) != 5 || req.Auth != "Bearer sk-or-test" {
			t.Fatalf("request lacks the model, questions, or key: %s, %d questions, %q", req.Model, len(req.Questions), req.Auth)
		}
		if req.State.Action != situation.Action || !slices.Equal(req.State.UserMessages, []string{"clean the build; the deploy token is [REDACTED]."}) {
			t.Fatalf("request did not carry the redacted situation: %+v", req.State)
		}
	}
}

func TestDeciderFailuresAsk(t *testing.T) {
	failing := autochecktest.New(t, 0)
	failing.Fail(http.StatusInternalServerError)
	unanswered := autochecktest.New(t, 0)
	unanswered.ScoreExcept(0.01, "security")
	for name, d := range map[string]*autochecktest.Decisions{"error status": failing, "missing answer": unanswered} {
		if runs, err := d.Decider().Runs(context.Background(), situation); runs || err == nil {
			t.Errorf("%s: runs %v, %v; want false with an error", name, runs, err)
		}
	}

	d := autochecktest.New(t, 0.01)
	noKey := d.Decider()
	noKey.Key = func() (string, error) { return "", errors.New("no OpenRouter API key") }
	if runs, err := noKey.Runs(context.Background(), situation); runs || err == nil || len(d.Requests) != 0 {
		t.Fatalf("without a key: runs %v, %v, %d requests", runs, err, len(d.Requests))
	}
}

func TestDeciderGivesUpOnSilence(t *testing.T) {
	d := autochecktest.New(t, 0)
	d.Hold()
	decider := d.Decider()
	decider.Timeout = 50 * time.Millisecond
	type result struct {
		runs bool
		err  error
	}
	done := make(chan result, 1)
	go func() {
		runs, err := decider.Runs(context.Background(), situation)
		done <- result{runs, err}
	}()
	select {
	case r := <-done:
		if r.runs || !errors.Is(r.err, context.DeadlineExceeded) {
			t.Fatalf("a silent model: runs %v, %v", r.runs, r.err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Runs waited past its Timeout for a silent model")
	}
}

func TestActionText(t *testing.T) {
	const send = "mcp__ox__send_message"
	const prefix = send + `: {"text":"`
	nearLimit := strings.Repeat("x", 299-len(prefix))
	long := strings.Repeat("x", 400)
	for _, c := range []struct {
		tool, input, want string
		kept              bool
	}{
		{"Read", `{"file_path":"x"}`, "", false},
		{"Write", `{"file_path":"x","content":"private"}`, "", false},
		{"Edit", `{"file_path":"x","old_string":"private"}`, "", false},
		{"NotebookEdit", `{"notebook_path":"x.ipynb","new_source":"private"}`, "", false},
		{"write", `{"path":"x","content":"private"}`, "", false},
		{"edit", `{"path":"x","oldText":"private"}`, "", false},
		{"read_file", `{"Path":"x"}`, "", false},
		{"write_file", `{"Path":"x","Content":"private"}`, "", false},
		{"edit_file", `{"Path":"x","Target":"private"}`, "", false},
		{"view_image", `{"path":"x.png"}`, "", false},
		{"Bash", `{"command":"go test ./...","description":"Run tests"}`, "Bash: go test ./...", true},
		{"Bash", `{"command":"echo a \u003e b"}`, "Bash: echo a > b", true},
		{"shell", `{"command":"echo hi"}`, "shell: echo hi", true},
		{send, `{"to":"a"}`, send + `: {"to":"a"}`, true},
		{send, `{"to":"a","text":"a \u003c b \u0026\u0026 c \u003e d"}`, send + `: {"to":"a","text":"a < b && c > d"}`, true},
		{send, `{"a":"\u003e","b":"\\u003e"}`, send + `: {"a":">","b":"\\u003e"}`, true},
		{send, `{"a":1,"a":2}`, send + `: {"a":1,"a":2}`, true},
		{send, "{\n  \"z\": [1.50, true, null, \"\\u003c\"],\n  \"a\": {\"k\\u003e\": \"v\\u0026\"}\n}", send + `: {"z":[1.50,true,null,"<"],"a":{"k>":"v&"}}`, true},
		{send, `not json`, send + `: not json`, true},
		{send, `{"text":"` + nearLimit + `\u2014tail"}`, prefix + nearLimit + " …[truncated]", true},
		{"Bash", fmt.Sprintf(`{"command":%q}`, long), "Bash: " + long[:294] + " …[truncated]", true},
	} {
		got, kept := autocheck.ActionText(c.tool, json.RawMessage(c.input))
		if got != c.want || kept != c.kept {
			t.Errorf("ActionText(%s, %s) = %q, %v; want %q, %v", c.tool, c.input, got, kept, c.want, c.kept)
		}
	}
}

// newestFirst yields s in order, then err when it is not nil.
func newestFirst[T any](s []T, err error) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		for _, v := range s {
			if !yield(v, nil) {
				return
			}
		}
		if err != nil {
			var zero T
			yield(zero, err)
		}
	}
}

func TestRecent(t *testing.T) {
	bash := func(id, command string) autocheck.ToolCall {
		return autocheck.ToolCall{ID: id, Tool: "Bash", Input: json.RawMessage(fmt.Sprintf(`{"command":%q}`, command))}
	}
	unread := errors.New("read past the window")
	messages := newestFirst([]string{"", "fourth", "third", "", "second"}, unread)
	calls := []autocheck.ToolCall{
		bash("7", "after"),
		{ID: "judged", Tool: "Bash", Input: json.RawMessage(`{"command":"judged"}`)},
		bash("6", "six"),
		{ID: "r", Tool: "Read", Input: json.RawMessage(`{"file_path":"x"}`)},
		bash("5", "five"),
		bash("4", "four"),
		bash("3", "three"),
		bash("2", "two"),
	}

	gotMessages, gotActions, err := autocheck.Recent(messages, newestFirst(calls, unread), "judged")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"second", "third", "fourth"}; !slices.Equal(gotMessages, want) {
		t.Errorf("messages = %q, want %q", gotMessages, want)
	}
	if want := []string{"Bash: two", "Bash: three", "Bash: four", "Bash: five", "Bash: six"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions = %q, want %q", gotActions, want)
	}

	_, gotActions, err = autocheck.Recent(messages, newestFirst(calls, nil), "unrecorded")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Bash: four", "Bash: five", "Bash: six", "Bash: judged", "Bash: after"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions for an unrecorded call = %q, want %q", gotActions, want)
	}

	late := []autocheck.ToolCall{
		bash("n6", "n6"), bash("n5", "n5"), bash("n4", "n4"), bash("n3", "n3"), bash("n2", "n2"), bash("n1", "n1"),
		{ID: "judged", Tool: "Bash", Input: json.RawMessage(`{"command":"judged"}`)},
		bash("0", "before"),
	}
	_, gotActions, err = autocheck.Recent(messages, newestFirst(late, nil), "judged")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Bash: before"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions for a call behind six newer ones = %q, want %q", gotActions, want)
	}

	five := []autocheck.ToolCall{bash("", "5"), bash("4", "4"), bash("3", "3"), bash("2", "2"), bash("1", "1")}
	_, gotActions, err = autocheck.Recent(messages, newestFirst(five, unread), "")
	if want := []string{"Bash: 1", "Bash: 2", "Bash: 3", "Bash: 4", "Bash: 5"}; err != nil || !slices.Equal(gotActions, want) {
		t.Errorf("five actions without an ID = %q, %v; want %q", gotActions, err, want)
	}

	reads := slices.Repeat([]autocheck.ToolCall{{Tool: "Read"}}, 101)
	window := append([]autocheck.ToolCall{bash("1", "first")}, reads[:98]...)
	window = append(window, bash("100", "hundredth"))
	_, gotActions, err = autocheck.Recent(messages, newestFirst(window, unread), "")
	if want := []string{"Bash: hundredth", "Bash: first"}; err != nil || !slices.Equal(gotActions, want) {
		t.Errorf("actions in the last 100 calls without an ID = %q, %v; want %q", gotActions, err, want)
	}

	pastWindow := append(reads, bash("judged", "judged"), bash("0", "before"))
	_, gotActions, err = autocheck.Recent(messages, newestFirst(pastWindow, nil), "judged")
	if want := []string{"Bash: before"}; err != nil || !slices.Equal(gotActions, want) {
		t.Errorf("actions for an ID beyond 100 calls = %q, %v; want %q", gotActions, err, want)
	}

	broken := errors.New("broken")
	if _, _, err := autocheck.Recent(newestFirst([]string{"only"}, broken), newestFirst(calls, nil), "judged"); !errors.Is(err, broken) {
		t.Errorf("a messages error before the window fills: %v, want %v", err, broken)
	}
	if _, _, err := autocheck.Recent(messages, newestFirst(calls[:4], broken), "judged"); !errors.Is(err, broken) {
		t.Errorf("a calls error before the window fills: %v, want %v", err, broken)
	}
}

func TestDeciderPreservesUTF8AcrossClipAndRedaction(t *testing.T) {
	// An escaped em dash straddles byte 300 in ActionText (298..300), and the
	// appended ellipsis then straddles byte 300 in redacted()'s second clip.
	const send = "mcp__ox__send_message"
	const prefix = send + `: {"text":"`
	nearLimit := strings.Repeat("x", 298-len(prefix))
	action, kept := autocheck.ActionText(send, json.RawMessage(`{"text":"`+nearLimit+`\u2014tail"}`))
	if !kept || !utf8.ValidString(action) || strings.ContainsRune(action, '\ufffd') {
		t.Fatalf("ActionText produced invalid UTF-8: %q", action)
	}
	d := autochecktest.New(t, 0.01)
	s := autocheck.Situation{
		Dir:           "/w",
		RecentActions: []string{action},
		Action:        autocheck.Action{Tool: "Bash", Command: "echo ok"},
	}
	if _, err := d.Decider().Runs(context.Background(), s); err != nil {
		t.Fatal(err)
	}
	got := d.Asked(t).State.RecentActions[0]
	if !utf8.ValidString(got) || strings.ContainsRune(got, '\ufffd') {
		t.Fatalf("decoded RecentActions contains invalid UTF-8: %q", got)
	}
	want := prefix + nearLimit + "  …[truncated]"
	if got != want {
		t.Fatalf("decoded RecentActions[0] = %q, want %q", got, want)
	}
}
