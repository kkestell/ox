package process

import (
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/children"
)

// Once the agent has ended, delivery discards the process's output, so the
// reader and delivery end with the process.
func TestDeliveryEndsWithTheAgent(t *testing.T) {
	captured, events, done := make(chan agent.Event), make(chan agent.Event), make(chan struct{})
	returned := make(chan struct{})
	go func() {
		deliverOutput(captured, events, done)
		close(returned)
	}()
	deadline := time.After(5 * time.Second)
	send := func(event agent.Event) {
		select {
		case captured <- event:
		case <-deadline:
			t.Fatal("delivery stopped reading the process's output")
		}
	}
	send("a line")
	close(done)
	send(Exit{})
	close(captured)
	select {
	case <-returned:
	case <-deadline:
		t.Fatal("delivery waited for an agent that has ended")
	}
}

// Terminate kills a process that ignores SIGTERM once after passes, and
// Reaped and children.WaitAll wait for that kill.
func TestTerminateKillsAProcessIgnoringSIGTERM(t *testing.T) {
	const after = 500 * time.Millisecond
	cmd := exec.Command("sh", "-c", "trap '' TERM; echo ready; exec sleep 60")
	events, done := make(chan agent.Event), make(chan struct{})
	parse := func(line []byte) agent.Event { return strings.TrimSpace(string(line)) }
	p, stdin, err := Start(cmd, "test", "test-session", parse, events, done)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cmd.Process.Kill()
		stdin.Close()
		close(done)
	})
	if e := <-events; e != "ready" {
		t.Fatalf("the process's first line was %+v", e)
	}

	// waited reports whether the process was still running when WaitAll
	// returned.
	waited := make(chan error, 1)
	go func() {
		children.WaitAll()
		waited <- cmd.Process.Signal(syscall.Signal(0))
	}()
	start := time.Now()
	p.Terminate(after)
	select {
	case <-p.Reaped():
	case <-time.After(5 * time.Second):
		t.Fatal("Reaped stayed open past the kill of a process that ignores SIGTERM")
	}
	if err := cmd.Process.Signal(syscall.Signal(0)); err == nil {
		t.Fatal("Reaped closed while the process was running")
	}
	if elapsed := time.Since(start); elapsed < after {
		t.Fatalf("the process ended %s after SIGTERM, before the kill", elapsed)
	}
	e := <-events
	if exit, ok := e.(Exit); !ok || exit.Err == nil || exit.Err.Error() != "signal: killed" {
		t.Fatalf("the process's exit was %+v, not a kill", e)
	}
	select {
	case err := <-waited:
		if err == nil {
			t.Fatal("WaitAll returned while the process was running")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("WaitAll waited past the kill of a process that ignores SIGTERM")
	}
}

// KillAll, which oxd runs on a second stop signal, sends a process SIGTERM, so
// its harness can end its tool processes. KillAll refuses later processes for
// the rest of the process, so the test runs in its own.
func TestKillAllSendsSIGTERM(t *testing.T) {
	if os.Getenv("OX_KILLALL_INNER") == "" {
		inner := exec.Command(os.Args[0], "-test.run=^TestKillAllSendsSIGTERM$", "-test.v")
		inner.Env = append(os.Environ(), "OX_KILLALL_INNER=1")
		if out, err := inner.CombinedOutput(); err != nil {
			t.Fatalf("inner run: %v\n%s", err, out)
		}
		return
	}
	cmd := exec.Command("sh", "-c", "trap 'kill $!; echo terminated; exit 0' TERM; echo ready; sleep 60 & wait")
	events, done := make(chan agent.Event), make(chan struct{})
	parse := func(line []byte) agent.Event { return strings.TrimSpace(string(line)) }
	_, stdin, err := Start(cmd, "test", "test-session", parse, events, done)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cmd.Process.Kill()
		stdin.Close()
		close(done)
	})
	if e := <-events; e != "ready" {
		t.Fatalf("the process's first line was %+v", e)
	}
	children.KillAll()
	if e := <-events; e != "terminated" {
		t.Fatalf("after KillAll the process sent %+v, not its SIGTERM trap's line", e)
	}
}
