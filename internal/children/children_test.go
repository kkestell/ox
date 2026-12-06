package children

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestRunOutput(t *testing.T) {
	stdout, stderr, err := Run(exec.Command("sh", "-c", `echo out; echo " err " >&2; exit 3`))
	if stdout != "out\n" {
		t.Errorf("stdout = %q, want %q", stdout, "out\n")
	}
	if stderr != "err" {
		t.Errorf("stderr = %q, want %q", stderr, "err")
	}
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 3 {
		t.Errorf("err = %v, want exit status 3", err)
	}
}

// TestRunWaitsAndRemoves checks that WaitAll waits for a process Run started
// and returns once Run has reaped it, even while a process it started still
// holds its stdout.
func TestRunWaitsAndRemoves(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := filepath.Join(t.TempDir(), "ready")
	cmd := exec.CommandContext(ctx, "sh", "-c", `sleep 30 & touch "$1"; wait`, "sh", ready)
	ran := make(chan error, 1)
	go func() {
		_, _, err := Run(cmd)
		ran <- err
	}()

	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		select {
		case err := <-ran:
			t.Fatalf("Run returned before the command was ready: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("the command did not become ready")
		}
		time.Sleep(10 * time.Millisecond)
	}

	waited := make(chan struct{})
	go func() {
		WaitAll()
		close(waited)
	}()
	select {
	case <-waited:
		t.Fatal("WaitAll returned while the command was running")
	case <-time.After(100 * time.Millisecond):
	}

	cancel()
	select {
	case err := <-ran:
		if err == nil {
			t.Error("Run returned no error for a killed command")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after its context ended")
	}
	select {
	case <-waited:
	case <-time.After(5 * time.Second):
		t.Fatal("WaitAll did not return after Run reaped the command")
	}
}
