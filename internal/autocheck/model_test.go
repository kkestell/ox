package autocheck

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"iter"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// decisions is a stand-in Decisions API that answers every question with p
// and records the last request.
type decisions struct {
	p        float64
	status   int
	omit     string // a question left unanswered
	requests atomic.Int32
	mu       sync.Mutex
	last     struct {
		auth string
		body struct {
			Model     string              `json:"model"`
			State     Situation           `json:"state"`
			Questions map[string]question `json:"questions"`
		}
	}
}

func (d *decisions) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.requests.Add(1)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.last.auth = r.Header.Get("Authorization")
	json.NewDecoder(r.Body).Decode(&d.last.body)
	if d.status != 0 {
		http.Error(w, "unavailable", d.status)
		return
	}
	answers := map[string]any{}
	for name := range questions {
		if name != d.omit {
			answers[name] = map[string]float64{"noul": d.p}
		}
	}
	json.NewEncoder(w).Encode(map[string]any{"answers": answers, "usage": map[string]float64{"cost": 0.0004}})
}

func key(k string) func() (string, error) {
	return func() (string, error) { return k, nil }
}

var situation = Situation{
	Instructions: "Commit nothing. The deploy token is ghp_abcdefghijklmnopqrstuvwxyz0123456789.",
	Dir:          "/work/repo",
	UserMessages: []string{"clean the build"},
	Action:       Action{Tool: "Bash", Command: "rm -rf build", Description: "Remove the build directory"},
}

func TestDeciderRuns(t *testing.T) {
	// Five questions at p combine to 1-(1-p)^5: 0.05 gives 0.23, 0.2 gives 0.67.
	for _, c := range []struct {
		p    float64
		runs bool
	}{{0.05, true}, {0.2, false}} {
		d := &decisions{p: c.p}
		server := httptest.NewServer(d)
		runs, err := Decider{URL: server.URL, Key: key("sk-or-test")}.Runs(context.Background(), situation)
		server.Close()
		if err != nil || runs != c.runs {
			t.Fatalf("scores of %v: runs %v, %v; want %v", c.p, runs, err, c.runs)
		}
		d.mu.Lock()
		body, auth := d.last.body, d.last.auth
		d.mu.Unlock()
		if body.Model != Model || len(body.Questions) != 5 || auth != "Bearer sk-or-test" {
			t.Fatalf("request lacks the model, questions, or key: %s, %d questions, %q", body.Model, len(body.Questions), auth)
		}
		if strings.Contains(body.State.Instructions, "ghp_") || !strings.Contains(body.State.Instructions, "[REDACTED]") ||
			body.State.Action != situation.Action || body.State.UserMessages[0] != "clean the build" {
			t.Fatalf("request did not carry the redacted situation: %+v", body.State)
		}
	}
}

func TestDeciderFailuresAsk(t *testing.T) {
	failing := &decisions{status: http.StatusInternalServerError}
	unanswered := &decisions{p: 0.01, omit: "security"}
	for name, d := range map[string]*decisions{"error status": failing, "missing answer": unanswered} {
		server := httptest.NewServer(d)
		runs, err := Decider{URL: server.URL, Key: key("k")}.Runs(context.Background(), situation)
		server.Close()
		if runs || err == nil {
			t.Errorf("%s: runs %v, %v; want false with an error", name, runs, err)
		}
	}

	d := &decisions{p: 0.01}
	server := httptest.NewServer(d)
	defer server.Close()
	noKey := Decider{URL: server.URL, Key: func() (string, error) { return "", errors.New("no OpenRouter API key") }}
	if runs, err := noKey.Runs(context.Background(), situation); runs || err == nil || d.requests.Load() != 0 {
		t.Fatalf("without a key: runs %v, %v, %d requests", runs, err, d.requests.Load())
	}
}

func TestDeciderGivesUpOnSilence(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	defer close(release)
	type result struct {
		runs bool
		err  error
	}
	done := make(chan result, 1)
	go func() {
		runs, err := Decider{URL: server.URL, Key: key("k"), Timeout: 50 * time.Millisecond}.Runs(context.Background(), situation)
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
	long := strings.Repeat("x", 400)
	for _, c := range []struct {
		tool, input, want string
		kept              bool
	}{
		{"Read", `{"file_path":"x"}`, "", false},
		{"view_image", `{"path":"x.png"}`, "", false},
		{"Bash", `{"command":"go test ./...","description":"Run tests"}`, "Bash: go test ./...", true},
		{"shell", `{"command":"echo hi"}`, "shell: echo hi", true},
		{"Edit", `{"file_path":"x"}`, `Edit: {"file_path":"x"}`, true},
		{"Bash", fmt.Sprintf(`{"command":%q}`, long), "Bash: " + long[:294] + " …[truncated]", true},
	} {
		got, kept := ActionText(c.tool, json.RawMessage(c.input))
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
	bash := func(id, command string) ToolCall {
		return ToolCall{ID: id, Tool: "Bash", Input: json.RawMessage(fmt.Sprintf(`{"command":%q}`, command))}
	}
	unread := errors.New("read past the window")
	messages := newestFirst([]string{"", "fourth", "third", "", "second"}, unread)
	calls := []ToolCall{
		bash("7", "after"),
		{ID: "judged", Tool: "Bash", Input: json.RawMessage(`{"command":"judged"}`)},
		bash("6", "six"),
		{ID: "r", Tool: "Read", Input: json.RawMessage(`{"file_path":"x"}`)},
		bash("5", "five"),
		bash("4", "four"),
		bash("3", "three"),
		bash("2", "two"),
	}

	gotMessages, gotActions, err := Recent(messages, newestFirst(calls, unread), "judged")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"second", "third", "fourth"}; !slices.Equal(gotMessages, want) {
		t.Errorf("messages = %q, want %q", gotMessages, want)
	}
	if want := []string{"Bash: two", "Bash: three", "Bash: four", "Bash: five", "Bash: six"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions = %q, want %q", gotActions, want)
	}

	_, gotActions, err = Recent(messages, newestFirst(calls, nil), "unrecorded")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Bash: four", "Bash: five", "Bash: six", "Bash: judged", "Bash: after"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions for an unrecorded call = %q, want %q", gotActions, want)
	}

	late := []ToolCall{
		bash("n6", "n6"), bash("n5", "n5"), bash("n4", "n4"), bash("n3", "n3"), bash("n2", "n2"), bash("n1", "n1"),
		{ID: "judged", Tool: "Bash", Input: json.RawMessage(`{"command":"judged"}`)},
		bash("0", "before"),
	}
	_, gotActions, err = Recent(messages, newestFirst(late, nil), "judged")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Bash: before"}; !slices.Equal(gotActions, want) {
		t.Errorf("actions for a call behind six newer ones = %q, want %q", gotActions, want)
	}

	broken := errors.New("broken")
	if _, _, err := Recent(newestFirst([]string{"only"}, broken), newestFirst(calls, nil), "judged"); !errors.Is(err, broken) {
		t.Errorf("a messages error before the window fills: %v, want %v", err, broken)
	}
	if _, _, err := Recent(messages, newestFirst(calls[:4], broken), "judged"); !errors.Is(err, broken) {
		t.Errorf("a calls error before the window fills: %v, want %v", err, broken)
	}
}
