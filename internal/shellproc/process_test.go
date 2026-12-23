package shellproc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/children"
)

func startTest(t *testing.T, dir, cmd string, stdin bool) *Process {
	t.Helper()
	p, err := Start(dir, cmd, stdin, filepath.Join(t.TempDir(), "out.log"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.Kill(); <-p.Reaped() })
	return p
}
func TestShellIO(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BUILD_PROFILE", "dev")
	t.Setenv("OX_SIGNING_IDENTITY", "me")
	t.Setenv("GITHUB_API_KEY", "key")
	p := startTest(t, dir, `printf '%s:%s:%s:%s\n' "$PWD" "$BUILD_PROFILE" "$OX_SIGNING_IDENTITY" "$GITHUB_API_KEY"; cat; printf '\377' >&2; exit 7`, true)
	if n, err := p.Write(t.Context(), "literal $HOME", true); err != nil || n != 13 {
		t.Fatalf("write: %d, %v", n, err)
	}
	if got := p.Wait(); got.ExitStatus() != 7 || p.Output() != dir+":dev:me:key\nliteral $HOME�" {
		t.Fatalf("%v %q", got, p.Output())
	}
	if _, err := p.Write(t.Context(), "late", false); err == nil {
		t.Fatal("wrote to closed stdin")
	}
}
func TestShellStartRefusal(t *testing.T) {
	spool := filepath.Join(t.TempDir(), "out.log")
	if p, err := Start(filepath.Join(t.TempDir(), "missing"), "pwd", false, spool); err == nil || p != nil {
		t.Fatalf("started in a missing directory: %v", err)
	}
	if _, err := os.Stat(spool); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("refused start left its output file: %v", err)
	}
}

func TestShellCapture(t *testing.T) {
	spool := filepath.Join(t.TempDir(), "out.log")
	p, err := Start(t.TempDir(), `head -c 4096 /dev/zero | tr '\0' a; head -c 32768 /dev/zero | tr '\0' b; head -c 4096 /dev/zero | tr '\0' c`, false, spool)
	if err != nil {
		t.Fatal(err)
	}
	if got := p.Wait(); got.ExitStatus() != 0 {
		t.Fatal(got)
	}
	want := strings.Repeat("a", 4096) + strings.Repeat("b", 12288) + "\n[... 8192 bytes omitted; full output in " + spool + " ...]\n" + strings.Repeat("b", 12288) + strings.Repeat("c", 4096)
	if got := p.Output(); got != want {
		t.Errorf("bad capture (%d bytes)", len(got))
	}
	full := strings.Repeat("a", 4096) + strings.Repeat("b", 32768) + strings.Repeat("c", 4096)
	if data, err := os.ReadFile(spool); err != nil || string(data) != full {
		t.Fatalf("saved %d bytes: %v", len(data), err)
	}
	if err := p.Discard(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(spool); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("discarded output file remains: %v", err)
	}
}
func TestShellCleanup(t *testing.T) {
	for _, stop := range []bool{false, true} {
		dir := t.TempDir()
		cmd := `sleep 60 & echo $! > child; printf ready`
		if stop {
			cmd += "; sleep 60"
		}
		p := startTest(t, dir, cmd, false)
		if stop {
			for p.Output() != "ready" {
				select {
				case <-t.Context().Done():
					t.Fatal(t.Context().Err())
				default:
					time.Sleep(time.Millisecond)
				}
			}
			p.Stop()
		}
		status := p.Wait()
		if stop && status.Signal() != syscall.SIGTERM || !stop && status.ExitStatus() != 0 {
			t.Fatal(status)
		}
		data, err := os.ReadFile(filepath.Join(dir, "child"))
		if err != nil {
			t.Fatal(err)
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
		if err != nil {
			t.Fatal(err)
		}
		// The killed child is reaped by init once its parent shell is gone.
		deadline := time.Now().Add(2 * time.Second)
		for !errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) {
			if time.Now().After(deadline) {
				syscall.Kill(pid, syscall.SIGKILL)
				t.Fatalf("background child %d still runs", pid)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
}

// KillAll refuses later processes for the rest of the process, so the test
// runs in its own, which exits as oxd does: as soon as KillAll returns.
func TestKillAllKillsShellGroup(t *testing.T) {
	if dir := os.Getenv("OX_KILLALL_DIR"); dir != "" {
		p := startTest(t, dir, "sleep 60 & echo $$ > group; printf ready; wait", false)
		for p.Output() != "ready" {
			select {
			case <-p.Reaped():
				t.Fatalf("shell exited before ready: %q", p.Output())
			case <-time.After(time.Millisecond):
			}
		}
		children.KillAll()
		os.Exit(0)
	}

	dir := t.TempDir()
	inner := exec.Command(os.Args[0], "-test.run=^TestKillAllKillsShellGroup$")
	// supervise kills the group too once it runs. One P and no race-detector
	// sleep at exit keep it from running before the exit, so only a signal
	// KillAll sent can reach the group.
	inner.Env = append(os.Environ(), "OX_KILLALL_DIR="+dir, "GOMAXPROCS=1", "GORACE=atexit_sleep_ms=0")
	if out, err := inner.CombinedOutput(); err != nil {
		t.Fatalf("inner run: %v\n%s", err, out)
	}
	data, err := os.ReadFile(filepath.Join(dir, "group"))
	if err != nil {
		t.Fatal(err)
	}
	var group int
	if _, err := fmt.Sscan(string(data), &group); err != nil || group <= 1 {
		t.Fatalf("invalid process group: %q", data)
	}
	deadline := time.Now().Add(5 * time.Second)
	for !errors.Is(syscall.Kill(-group, 0), syscall.ESRCH) {
		if time.Now().After(deadline) {
			syscall.Kill(-group, syscall.SIGKILL)
			t.Fatalf("shell group %d survived forced quit", group)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestContendingWrites(t *testing.T) {
	dir := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(dir, "gate"), 0600); err != nil {
		t.Fatal(err)
	}
	p := startTest(t, dir, `read release <gate; wc -c`, true)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	type result struct {
		delivered int
		err       error
	}
	done := make(chan result, 2)
	for range 2 {
		go func() {
			total := 0
			for {
				n, err := p.Write(ctx, strings.Repeat("x", MaxWrite), false)
				total += n
				if err != nil {
					done <- result{total, err}
					return
				}
			}
		}()
	}
	first := <-done
	if first.err.Error() != "a write is already in progress" {
		t.Fatal(first)
	}
	cancel()
	second := <-done
	if !errors.Is(second.err, context.Canceled) {
		t.Fatal(second)
	}
	if err := os.WriteFile(filepath.Join(dir, "gate"), []byte("go\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Write(t.Context(), "", true); err != nil {
		t.Fatal(err)
	}
	if status := p.Wait(); status.ExitStatus() != 0 || strings.TrimSpace(p.Output()) != fmt.Sprint(first.delivered+second.delivered) {
		t.Fatalf("delivered %+v %+v, read %s", first, second, p.Output())
	}
}

func TestShellDescendantGrace(t *testing.T) {
	dir := t.TempDir()
	p := startTest(t, dir, `bash -c 'trap "echo cleaned > marker; exit" TERM; echo ready; while :; do sleep 1; done' & wait`, false)
	for !strings.Contains(p.Output(), "ready") {
		select {
		case <-p.Reaped():
			t.Fatal(p.Output())
		case <-time.After(time.Millisecond):
		}
	}
	p.Stop()
	p.Wait()
	if _, err := os.Stat(filepath.Join(dir, "marker")); err != nil {
		t.Fatal(err)
	}
}

func TestDetachedPipe(t *testing.T) {
	// This descendant deliberately leaves the group, but holds the output descriptor.
	dir := t.TempDir()
	p := startTest(t, dir, `python3 -c 'import subprocess; p = subprocess.Popen(["sleep", "60"], start_new_session=True); print(p.pid, file=open("pid", "w"))'`, false)
	p.Wait()
	data, err := os.ReadFile(filepath.Join(dir, "pid"))
	if err != nil {
		t.Fatal(err)
	}
	var pid int
	if _, err := fmt.Sscan(string(data), &pid); err != nil || pid <= 0 {
		t.Fatal(string(data))
	}
	syscall.Kill(pid, syscall.SIGKILL)
}

func TestFullPipeDeadline(t *testing.T) {
	p := startTest(t, t.TempDir(), `exec sleep 60`, true)
	for {
		n, err := p.Write(t.Context(), strings.Repeat("a", MaxWrite), false)
		if errors.Is(err, os.ErrDeadlineExceeded) {
			if n == MaxWrite {
				t.Fatalf("wrote all %d bytes on timeout", n)
			}
			return
		}
		if err != nil || n != MaxWrite {
			t.Fatalf("wrote %d: %v", n, err)
		}
	}
}
