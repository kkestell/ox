package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/server"
	"github.com/kkestell/ox/internal/store"
)

func TestMain(m *testing.M) {
	if os.Getenv("OX_MCP_TEST_MAIN") == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

type reply struct {
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// lines reads JSON lines from r, delivering them in order.
type lines struct {
	t  *testing.T
	ch chan reply
}

func readLines(t *testing.T, r io.Reader) *lines {
	t.Helper()
	l := &lines{t: t, ch: make(chan reply, 100)}
	go func() {
		scanner := bufio.NewScanner(r)
		for scanner.Scan() {
			var m reply
			if err := json.Unmarshal(scanner.Bytes(), &m); err != nil {
				t.Errorf("not JSON: %q", scanner.Text())
			}
			l.ch <- m
		}
		close(l.ch)
	}()
	return l
}

func (l *lines) next() reply {
	l.t.Helper()
	select {
	case m, ok := <-l.ch:
		if !ok {
			l.t.Fatal("stream ended")
		}
		return m
	case <-time.After(5 * time.Second):
		l.t.Fatal("no line within 5s")
	}
	return reply{}
}

// ends reports that nothing more arrives before the stream closes.
func (l *lines) ends() {
	l.t.Helper()
	select {
	case m, ok := <-l.ch:
		if ok {
			l.t.Fatalf("unexpected line %+v", m)
		}
	case <-time.After(5 * time.Second):
		l.t.Fatal("stream did not end")
	}
}

type client struct {
	conn  net.Conn
	lines *lines
	id    int
}

func (p *client) send(method string, params any) int {
	p.id++
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": p.id, "method": method, "params": params})
	if _, err := p.conn.Write(append(line, '\n')); err != nil {
		p.lines.t.Fatal(err)
	}
	return p.id
}

// call sends a request and returns its response, skipping notifications.
func (p *client) call(method string, params any) reply {
	id := p.send(method, params)
	for {
		m := p.lines.next()
		if string(m.ID) == fmt.Sprint(id) {
			return m
		}
	}
}

// startOxd serves a real socket in-process and returns its path and a client
// connected to it, with a parked session.
func startOxd(t *testing.T) (socket string, p *client, sessionID string) {
	t.Helper()
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxmcp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	st, err := store.Open(filepath.Join(dir, "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(filepath.Join(dir, "none.json"))
	if err != nil {
		t.Fatal(err)
	}
	// The fake harness runs and titles sessions in place of the built-in
	// configuration's harnesses.
	echo := agent.Harness{Start: fake.Start, Ask: fake.Ask}
	harnesses := map[string]agent.Harness{cfg.Defaults.Harness: echo, cfg.Titling.Harness: echo}
	s, err := server.New(st, cfg, harnesses, server.MCP{}, t.TempDir(), t.TempDir(), "", nil, openrouter.NewMemory(""))
	if err != nil {
		t.Fatal(err)
	}
	socket = filepath.Join(dir, "s.sock")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	go s.Serve(l)
	t.Cleanup(func() { l.Close(); s.Close(); st.Close() })

	conn, err := net.Dial("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	p = &client{conn: conn, lines: readLines(t, conn)}
	var w struct {
		ID string `json:"workspace_id"`
	}
	json.Unmarshal(p.call("workspace/create", map[string]string{"path": t.TempDir()}).Result, &w)
	var created struct {
		ID string `json:"session_id"`
	}
	r := p.call("session/create", map[string]string{
		"workspace_id": w.ID, "harness": cfg.Defaults.Harness, "model": cfg.Defaults.Model,
		"effort": cfg.Defaults.Effort, "permission_mode": string(cfg.Defaults.PermissionMode), "text": "first",
	})
	if r.Error != nil {
		t.Fatalf("session/create: %+v", r.Error)
	}
	json.Unmarshal(r.Result, &created)
	return socket, p, created.ID
}

type forwarder struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout *lines
	stderr *bytes.Buffer
	id     int
}

func startForwarder(t *testing.T, env ...string) *forwarder {
	t.Helper()
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), append([]string{"OX_MCP_TEST_MAIN=1"}, env...)...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	f := &forwarder{cmd: cmd, stdin: stdin, stdout: readLines(t, stdout), stderr: &bytes.Buffer{}}
	cmd.Stderr = f.stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { stdin.Close(); cmd.Process.Kill(); cmd.Wait() })
	return f
}

func (f *forwarder) send(method string, params any) {
	f.id++
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": f.id, "method": method, "params": params})
	f.stdin.Write(append(line, '\n'))
}

func (f *forwarder) call(method string, params any) reply {
	f.send(method, params)
	return f.stdout.next()
}

// exit waits for the forwarder to end and returns its exit code.
func (f *forwarder) exit(t *testing.T) int {
	t.Helper()
	err := f.cmd.Wait()
	var exitErr *exec.ExitError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &exitErr):
		return exitErr.ExitCode()
	}
	t.Fatal(err)
	return -1
}

// The forwarder attaches to its session and copies a tool call and its reply,
// and no notification meant for clients, then exits cleanly when its input
// ends.
func TestForwarder(t *testing.T) {
	socket, p, sessionID := startOxd(t)
	f := startForwarder(t, "OX_SOCKET="+socket, "OX_SESSION_ID="+sessionID)

	// The client sees this notification; the forwarder must not.
	p.call("workspace/create", map[string]string{"path": t.TempDir()})
	r := f.call("tools/call", map[string]any{"name": "list_models", "arguments": map[string]any{}})
	var called struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	json.Unmarshal(r.Result, &called)
	if string(r.ID) != "1" || r.Error != nil || called.IsError || len(called.Content) != 1 {
		t.Fatalf("tools/call answered %s, %s, %+v", r.ID, r.Result, r.Error)
	}

	// The attached session, not the client, is the parent of a new child.
	r = f.call("tools/call", map[string]any{"name": "create_session", "arguments": map[string]string{"name": "kid", "title": "Work: kid", "message": "hi"}})
	var kid struct {
		ID string `json:"session_id"`
		agent.Settings
	}
	if r.Error != nil || json.Unmarshal(r.Result, &called) != nil || called.IsError || len(called.Content) != 1 ||
		json.Unmarshal([]byte(called.Content[0].Text), &kid) != nil || kid.ID == "" || kid.PermissionMode != agent.Manual {
		t.Fatalf("create_session answered %s, %+v", r.Result, r.Error)
	}
	r = f.call("tools/call", map[string]any{"name": "send_message", "arguments": map[string]string{"to": kid.ID, "text": "hello"}})
	if r.Error != nil || json.Unmarshal(r.Result, &called) != nil || called.IsError || len(called.Content) != 1 || !strings.HasSuffix(called.Content[0].Text, " for "+kid.ID+".") {
		t.Fatalf("send_message answered %s, %+v", r.Result, r.Error)
	}

	f.stdin.Close()
	f.stdout.ends()
	if code := f.exit(t); code != 0 || f.stderr.Len() != 0 {
		t.Fatalf("exit %d, stderr %q", code, f.stderr)
	}
}

func TestForwarderRequiresASession(t *testing.T) {
	socket, _, _ := startOxd(t)
	f := startForwarder(t, "OX_SOCKET="+socket, "OX_SESSION_ID=")
	f.stdout.ends()
	if code := f.exit(t); code != 1 || !bytes.Contains(f.stderr.Bytes(), []byte("session_id is required")) {
		t.Fatalf("exit %d, stderr %q", code, f.stderr)
	}
}

func TestForwarderWithoutOxd(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "none.sock")
	f := startForwarder(t, "OX_SOCKET="+socket, "OX_SESSION_ID=x")
	f.stdout.ends()
	if code := f.exit(t); code != 1 || !bytes.Contains(f.stderr.Bytes(), []byte("session x:")) || !bytes.Contains(f.stderr.Bytes(), []byte(socket)) {
		t.Fatalf("exit %d, stderr %q", code, f.stderr)
	}
}

func TestForwarderDropsLinesBeforeAttach(t *testing.T) {
	dir, err := os.MkdirTemp("", "oxmcp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s.sock")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		bufio.NewReader(c).ReadBytes('\n')
		c.Write([]byte(`{"jsonrpc":"2.0","method":"session/update","params":{}}` + "\n"))
		c.Write([]byte(`{"jsonrpc":"2.0","id":"attach","result":{}}` + "\n"))
	}()
	f := startForwarder(t, "OX_SOCKET="+socket, "OX_SESSION_ID=x")
	f.stdout.ends()
	if code := f.exit(t); code != 0 {
		t.Fatalf("exit %d, stderr %q", code, f.stderr)
	}
}
