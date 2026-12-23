// Package shellproc supervises one Bash invocation and its process group.
package shellproc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/kkestell/ox/internal/children"
)

const MaxWrite = 16 << 10

// half is how much of each end of a long output Output returns. It leaves
// room for JSON escapes under the 50,000 characters past which Claude Code saves
// an MCP result to a file instead of showing it.
const half = 16 << 10

type Process struct {
	stdin              *os.File
	writeMu            sync.Mutex
	output             capture
	stop, kill         chan struct{}
	stopOnce, killOnce sync.Once
	done               chan struct{}
	status             syscall.WaitStatus // published by closing done
}

// Start runs command and saves all of its output in a new file at spool,
// which Discard removes.
func Start(dir, command string, stdin bool, spool string) (*Process, error) {
	file, err := os.OpenFile(spool, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, err
	}
	p, err := start(dir, command, stdin, spool, file)
	if err != nil {
		file.Close()
		os.Remove(spool)
	}
	return p, err
}

func start(dir, command string, stdin bool, spool string, file *os.File) (*Process, error) {
	cmd := exec.Command("bash", "-c", command)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	out, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer writer.Close()
	cmd.Stdout, cmd.Stderr = writer, writer
	p := &Process{output: capture{path: spool, file: file}, stop: make(chan struct{}), kill: make(chan struct{}), done: make(chan struct{})}
	if stdin {
		in, feed, err := os.Pipe()
		if err != nil {
			out.Close()
			return nil, err
		}
		defer in.Close()
		cmd.Stdin, p.stdin = in, feed
	}
	// oxd exits as soon as KillAll returns, so it cannot wait for supervise
	// to send the group's SIGKILL.
	kill := func() {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		p.Kill()
	}
	if err := children.Start(cmd, kill); err != nil {
		if p.stdin != nil {
			p.stdin.Close()
		}
		out.Close()
		return nil, err
	}
	go p.supervise(cmd, out)
	return p, nil
}

func (p *Process) supervise(cmd *exec.Cmd, out *os.File) {
	drained := make(chan struct{})
	go func() { io.Copy(&p.output, out); close(drained) }()
	exited := make(chan struct{})
	go func() { cmd.Wait(); close(exited) }()
	group := -cmd.Process.Pid
	select {
	case <-exited:
	case <-p.kill:
	case <-p.stop:
	}
	// The grace period belongs to the group: its leader can exit while
	// a child is still handling TERM, even after an ordinary shell exit.
	if syscall.Kill(group, syscall.SIGTERM) == nil {
		grace := time.NewTimer(2 * time.Second)
		select {
		case <-exited:
			if syscall.Kill(group, 0) == nil {
				select {
				case <-grace.C:
				case <-p.kill:
				}
			}
		case <-grace.C:
		case <-p.kill:
		}
		grace.Stop()
		syscall.Kill(group, syscall.SIGKILL)
	}
	<-exited
	if p.stdin != nil {
		p.stdin.Close()
	}
	select {
	case <-drained:
	case <-time.After(time.Second):
	}
	out.Close()
	<-drained
	p.output.file.Close()
	p.status = cmd.ProcessState.Sys().(syscall.WaitStatus)
	children.Done(cmd)
	close(p.done)
}

func (p *Process) Stop()                    { p.stopOnce.Do(func() { close(p.stop) }) }
func (p *Process) Kill()                    { p.killOnce.Do(func() { close(p.kill) }) }
func (p *Process) Reaped() <-chan struct{}  { return p.done }
func (p *Process) Wait() syscall.WaitStatus { <-p.done; return p.status }
func (p *Process) Output() string           { return p.output.text() }

// Discard removes the file of the full output, even while the command runs.
func (p *Process) Discard() error { return os.Remove(p.output.path) }

// Stdin reports whether the command was started with a stdin that Write feeds.
func (p *Process) Stdin() bool { return p.stdin != nil }

// Write requires a process started with stdin and never queues behind another write.
// n includes bytes delivered before an error.
func (p *Process) Write(ctx context.Context, text string, eof bool) (n int, err error) {
	if len(text) > MaxWrite || (text == "" && !eof) {
		return 0, errors.New("write requires up to 16 KiB of text or close_stdin")
	}
	if !p.writeMu.TryLock() {
		return 0, errors.New("a write is already in progress")
	}
	defer p.writeMu.Unlock()
	if err = p.stdin.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return 0, err
	}
	if err = ctx.Err(); err != nil {
		return 0, err
	}
	interrupted := make(chan struct{})
	unwatch := context.AfterFunc(ctx, func() {
		p.stdin.SetWriteDeadline(time.Now())
		close(interrupted)
	})
	defer func() {
		if !unwatch() {
			<-interrupted // do not change the next writer's deadline
		}
	}()
	if text != "" {
		n, err = p.stdin.WriteString(text)
		if err != nil && ctx.Err() != nil {
			err = ctx.Err()
		}
	}
	if err == nil && eof {
		err = p.stdin.Close()
	}
	return n, err
}

// capture keeps the beginning and end of the output and saves all of it in
// file. A failed save leaves err set and saves nothing more, so the output
// keeps draining.
type capture struct {
	mu         sync.Mutex
	head, tail []byte
	total      int64
	path       string
	file       *os.File
	err        error
}

func (c *capture) Write(b []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err == nil {
		_, c.err = c.file.Write(b)
	}
	n := len(b)
	c.total += int64(n)
	take := min(half-len(c.head), n)
	c.head = append(c.head, b[:take]...)
	b = b[take:]
	if len(b) >= half {
		c.tail = append(c.tail[:0], b[len(b)-half:]...)
	} else {
		if drop := len(c.tail) + len(b) - half; drop > 0 {
			c.tail = c.tail[:copy(c.tail, c.tail[drop:])]
		}
		c.tail = append(c.tail, b...)
	}
	return n, nil
}
func (c *capture) text() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if dropped := c.total - int64(len(c.head)+len(c.tail)); dropped > 0 {
		full := "full output in " + c.path
		if c.err != nil {
			full = "full output not saved: " + c.err.Error()
		}
		return fmt.Sprintf("%s\n[... %d bytes omitted; %s ...]\n%s", strings.ToValidUTF8(string(c.head), "�"), dropped, full, strings.ToValidUTF8(string(c.tail), "�"))
	}
	return strings.ToValidUTF8(string(c.head)+string(c.tail), "�")
}
