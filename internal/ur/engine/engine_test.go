package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"
)

// A command from oxd that ur cannot read or carry out ends ur with status 1
// and an error that names it.
func TestBadCommand(t *testing.T) {
	for line, want := range map[string]string{
		`not json`:             "read command: ",
		`{"type":"bogus"}`:     `unknown command "bogus"`,
		`{"type":"input"}`:     "input command without an input",
		`{"type":"configure"}`: "configure command without settings",
	} {
		t.Run(line, func(t *testing.T) {
			stderr := new(bytes.Buffer)
			status := run([]string{"-dir=" + t.TempDir(), "-model=m"}, "test-key", strings.NewReader(line+"\n"), io.Discard, stderr)
			if status != 1 || !strings.Contains(stderr.String(), want) {
				t.Errorf("status %d and stderr %q, not 1 and %q", status, stderr, want)
			}
		})
	}
}

// ur given no key on fd 3 exits with status 1 and says so.
func TestNoKey(t *testing.T) {
	stderr := new(bytes.Buffer)
	status := run([]string{"-dir=" + t.TempDir(), "-model=m"}, "", strings.NewReader(""), io.Discard, stderr)
	if want := "no OpenRouter API key on fd 3"; status != 1 || !strings.Contains(stderr.String(), want) {
		t.Errorf("status %d and stderr %q, not 1 and %q", status, stderr, want)
	}
}

// running is an engine whose turn is running, writing its events to out.
func running(t *testing.T) (*engine, *bytes.Buffer) {
	t.Helper()
	out := new(bytes.Buffer)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	e := &engine{
		workspace: t.TempDir(), out: json.NewEncoder(out), stderr: io.Discard,
		events: make(chan event), stopped: make(chan struct{}),
		conv: &conversation{dir: t.TempDir(), token: "conversation"},
		turn: &turn{ctx: ctx, cancel: cancel, step: streaming{}},
	}
	return e, out
}

// Output that reaches the engine after its turn has ended, such as a delta
// read before an interrupt, belongs to no later turn: it is neither saved nor
// published, and the running turn goes on.
func TestStaleOutput(t *testing.T) {
	t.Run("delta", func(t *testing.T) {
		e, out := running(t)
		current := e.turn
		err := e.handle(delta{turn: &turn{}, text: "late"})
		if err != nil || out.Len() != 0 || len(e.conv.entries) != 0 || e.turn != current {
			t.Errorf("a stale delta returned %v, wrote %q, saved %+v, and left turn %p, not %p", err, out, e.conv.entries, e.turn, current)
		}
	})
	t.Run("end of request", func(t *testing.T) {
		e, out := running(t)
		current := e.turn
		err := e.handle(streamed{turn: &turn{}, err: errors.New("context canceled")})
		if err != nil || out.Len() != 0 || e.turn != current {
			t.Errorf("a stale request's end returned %v, wrote %q, and left turn %p, not %p", err, out, e.turn, current)
		}
	})
	t.Run("command outcome", func(t *testing.T) {
		e, out := running(t)
		current := e.turn
		e.turn.step = &calling{call: toolCall{ID: "call_2"}, id: 2}
		err := e.handle(answered{id: 1, outcome: outcome{text: "old result"}})
		if err != nil || out.Len() != 0 || len(e.conv.entries) != 0 || e.turn != current {
			t.Errorf("a stale command outcome returned %v, wrote %q, saved %+v, and left turn %p, not %p", err, out, e.conv.entries, e.turn, current)
		}
	})
}
