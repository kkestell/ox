package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/store"
	"github.com/kkestell/ox/internal/ur"
)

const haiku = "claude-haiku-5-5"

// live is one section of TestLive: its t, a client that reports to it, and
// its own daemon's workspace and its directory, store, MCP forwarder and
// socket, and shutdown, which stops the daemon.
type live struct {
	t         *testing.T
	c         *client
	workspace string
	dir       string
	st        *store.Store
	mcp       MCP
	shutdown  func()
}

// liveRequest is the part of a Claude approval request the sections read.
type liveRequest struct {
	ToolName string          `json:"tool_name"`
	Input    json.RawMessage `json:"input"`
}

func allow(r liveRequest) any {
	return map[string]any{"behavior": "allow", "updatedInput": r.Input}
}

// denyBash allows every call but Bash, which it denies with an interrupt and
// records in denied.
func denyBash(denied *bool) func(liveRequest) any {
	return func(r liveRequest) any {
		if r.ToolName == "Bash" {
			*denied = true
			return map[string]any{"behavior": "deny", "message": "no", "interrupt": true}
		}
		return allow(r)
	}
}

// refuse fails the section for any call that asks for approval.
func (l *live) refuse(r liveRequest) any {
	l.t.Errorf("%s asked for approval", r.ToolName)
	return map[string]any{"behavior": "deny", "message": "no", "interrupt": true}
}

// firstPrompt is the prompt createLive starts each session with.
const firstPrompt = "Reply with just the word ok."

// createLive creates an ordinary session in workspace with firstPrompt and
// returns its ID at once, without waiting for the first turn. It is the one
// shape of an ordinary live creation request; worktree has the session work
// in a new worktree.
func createLive(c *client, workspace, harness string, settings agent.Settings, worktree bool) string {
	c.t.Helper()
	params := map[string]any{
		"workspace_id": workspace, "harness": harness, "model": settings.Model, "effort": settings.Effort,
		"permission_mode": settings.PermissionMode, "text": firstPrompt,
	}
	if worktree {
		params["worktree"] = true
	}
	var created struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", params), &created)
	if created.SessionID == "" {
		c.t.Fatal("session/create returned no session_id")
	}
	return created.SessionID
}

// create creates a Claude session and returns its ID once its first turn has
// ended, with the client's messages about it forgotten.
func (l *live) create(mode string) string {
	l.t.Helper()
	id := createLive(l.c, l.workspace, "claude", agent.Settings{Model: haiku, Effort: "low", PermissionMode: agent.PermissionMode(mode)}, false)
	l.idle(id)
	l.c.forget(id)
	return id
}

// turn sends text to session id, answers each approval with answer, and
// returns the tools Claude called once the session is idle.
func (l *live) turn(id, text string, answer func(liveRequest) any) []string {
	l.t.Helper()
	l.c.forget(id)
	l.c.call("session/send", map[string]string{"session_id": id, "text": text})
	var tools []string
	for {
		var u agent.Update
		l.c.next(func(m message) bool {
			if m.Method != "session/update" || m.sessionID() != id {
				return false
			}
			u = agent.Update{}
			json.Unmarshal(m.Params, &u)
			return u.Type == "tool_use" || u.Type == "approval" || (u.Type == "state" && u.State == "idle")
		})
		switch u.Type {
		case "tool_use":
			tools = append(tools, u.ToolName)
		case "approval":
			var r liveRequest
			json.Unmarshal(u.Request, &r)
			l.c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": answer(r)})
		default:
			return tools
		}
	}
}

// labelIn returns the next label session/labeled gives session id on c.
func labelIn(c *client, id string) string {
	c.t.Helper()
	m := c.next(func(m message) bool { return m.Method == "session/labeled" && m.sessionID() == id })
	var params struct {
		Label string `json:"label"`
	}
	json.Unmarshal(m.Params, &params)
	return params.Label
}

func (l *live) idle(id string) {
	l.t.Helper()
	for l.c.update(id, "state").State != "idle" {
	}
}

// stop interrupts session id and fails unless the reply follows the state
// that ends the stopped turn.
func (l *live) stop(id string) {
	l.t.Helper()
	l.c.call("session/interrupt", map[string]string{"session_id": id})
	for _, m := range l.c.backlog {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if m.Method == "session/update" && m.sessionID() == id && u.Type == "state" && (u.State == "idle" || u.State == "background") {
			return
		}
	}
	var seen []string
	for _, m := range l.c.backlog {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if m.sessionID() == id {
			seen = append(seen, u.Type+" "+u.State)
		}
	}
	l.t.Errorf("session/interrupt answered before the stopped turn ended, after %q", seen)
}

// parked reports whether session id has parked since the client last
// forgot it.
func (l *live) parked(id string) bool {
	for _, m := range l.c.received(id) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if m.Method == "session/update" && u.Type == "parked" {
			return true
		}
	}
	return false
}

func (l *live) resumeToken(id string) string {
	l.t.Helper()
	workspaces, err := l.st.Workspaces()
	if err != nil {
		l.t.Fatal(err)
	}
	for _, w := range workspaces {
		for _, record := range w.Sessions {
			if record.ID == id {
				return record.ResumeToken
			}
		}
	}
	l.t.Fatalf("session %s not found in the database", id)
	return ""
}

// usage returns the windows of the last usage update in session id's
// history.
func (l *live) usage(id string) []agent.UsageWindow {
	l.t.Helper()
	var got struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": id}), &got)
	var windows []agent.UsageWindow
	for _, u := range got.History {
		if u.Type == agent.UpdateUsage {
			windows = u.Usage
		}
	}
	return windows
}

// listModels has session id list Ox's models without asking.
func (l *live) listModels(id string) {
	l.t.Helper()
	tools := l.turn(id, "Call the mcp__ox__list_models tool now, then reply with just ok.", l.refuse)
	if !slices.Contains(tools, "mcp__ox__list_models") {
		l.t.Fatalf("Haiku did not call mcp__ox__list_models (%v); run again", tools)
	}
	for _, m := range l.c.received(id) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if u.Type == "tool_result" && !u.Result.IsError && strings.Contains(u.Result.Text, haiku) {
			return
		}
	}
	l.t.Errorf("list_models returned no catalog: %v", l.c.received(id))
}

const steerText = "Also reply with the word steered."

// steer sends a prompt that waits on a Bash approval, then sends a second
// prompt while it waits, and returns the approval and the second prompt's ID.
func (l *live) steer(id string) (agent.Update, string) {
	l.t.Helper()
	l.c.forget(id)
	l.c.call("session/send", map[string]string{"session_id": id, "text": "Use the Bash tool to run `sleep 3 && touch steer.txt`, then reply with just the word done."})
	asked := l.c.update(id, "approval")
	var queued struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": id, "text": steerText}), &queued)
	var u agent.Update
	l.c.next(func(m message) bool {
		if m.Method != "session/update" || m.sessionID() != id {
			return false
		}
		u = agent.Update{}
		json.Unmarshal(m.Params, &u)
		return u.Type == "prompt_queued" && u.MessageID == queued.MessageID
	})
	if u.Text != steerText {
		l.t.Errorf("prompt_queued carried %q", u.Text)
	}
	if busy := l.c.request("session/send", map[string]string{"session_id": id, "text": "again"}); busy.Error == nil || busy.Error.Code != sessionBusy {
		l.t.Errorf("a second prompt was queued: %+v", busy.Error)
	}
	return asked, queued.MessageID
}

// message has a session in mode list the sessions and message another
// top-level one, without asking, and Ox refuses the message, which never
// reaches the other session.
func (l *live) message(mode string) {
	l.t.Helper()
	from, to := l.create(mode), l.create("manual")
	tools := l.turn(from, "Do both steps. Step 1: load and call the mcp__ox__list_sessions tool. "+
		"Step 2: load and call the mcp__ox__send_message tool with to set to "+to+
		` and text "Reply with just the word ok, without calling any tool." Then reply with just ok.`, l.refuse)
	if !slices.Contains(tools, "mcp__ox__list_sessions") || !slices.Contains(tools, "mcp__ox__send_message") {
		l.t.Fatalf("Haiku did not call list_sessions and send_message (%v); run again: %s", tools, describe(l.c.received(from)))
	}
	listedRecipient, refused := false, false
	for _, m := range l.c.received(from) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		switch {
		case u.Type == "tool_result" && !u.Result.IsError && strings.Contains(u.Result.Text, `"session_id":"`+to+`"`):
			listedRecipient = true
		case u.Type == "tool_result" && u.Result.IsError && strings.Contains(u.Result.Text, "not a child of yours"):
			refused = true
		}
	}
	if !listedRecipient {
		l.t.Errorf("list_sessions did not list the other session: %v", l.c.received(from))
	}
	if !refused {
		l.t.Errorf("the message to another top-level session was not refused: %v", l.c.received(from))
	}
	for _, m := range l.c.received(to) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if u.Type == "prompt_queued" || u.Type == "prompt" {
			l.t.Errorf("the refused message reached the other session: %s", m.Params)
		}
	}
}

func describe(messages []message) string {
	var b strings.Builder
	for _, m := range messages {
		b.Write(m.Params)
		b.WriteString("\n")
	}
	return b.String()
}

// TestLive runs sections against real Claude Code with Haiku. Each section
// creates the sessions it uses, so -run TestLive/<section> runs one alone.
func TestLive(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real Claude with Haiku, as make test-live does")
	}
	const parkAfter = 15 * time.Second
	cfg, err := config.Load(filepath.Join(t.TempDir(), "none.json")) // the built-in configuration
	if err != nil {
		t.Fatal(err)
	}
	// Claude's own model list takes every built-in model at its efforts, and
	// lists Haiku 4.5 without effort.
	check := claude.Harness("claude", true, "", noKey).CheckEfforts
	for _, model := range cfg.Harnesses["claude"].Models {
		var efforts []string
		for _, effort := range model.Efforts {
			efforts = append(efforts, effort.ID)
		}
		if err := check(model.ID, efforts); err != nil {
			t.Fatalf("Claude refused a built-in model: %v", err)
		}
	}
	if err := check("claude-haiku-4-5-20251001", []string{"low"}); err == nil || !strings.Contains(err.Error(), "no effort level") {
		t.Errorf("Claude took Haiku 4.5 at low effort: %v", err)
	}
	// t.TempDir is too long for a socket path on macOS.
	bin, err := os.MkdirTemp("", "oxlive")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(bin) })
	forwarder := filepath.Join(bin, "ox-mcp")
	if out, err := exec.Command("go", "build", "-o", forwarder, "../../cmd/ox-mcp").CombinedOutput(); err != nil {
		t.Fatalf("build ox-mcp: %v\n%s", err, out)
	}
	gitEnv(t) // for the worktree section, which cannot set it in parallel
	// A stored session whose conversation Claude does not have.
	const lost = "lost-session"
	// serve starts l's daemon and connects l's client to it.
	serve := func(l *live, park time.Duration) {
		l.t.Helper()
		s, err := newServer(l.st, cfg, park, map[string]agent.Harness{"claude": claude.Harness("claude", true, "", noKey)}, l.mcp)
		if err != nil {
			l.t.Fatal(err)
		}
		l.t.Cleanup(s.Close)
		listener, err := net.Listen("unix", l.mcp.Socket)
		if err != nil {
			l.t.Fatal(err)
		}
		l.t.Cleanup(func() { listener.Close() })
		go s.Serve(listener)
		l.shutdown = func() { s.Close(); listener.Close() }
		l.c = connect(l.t, s)
	}
	// Each section runs in parallel with its own daemon, store, workspace,
	// and socket, so no section sees another's sessions or restarts.
	section := func(name string, run func(l *live)) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			socket, err := os.MkdirTemp("", "oxlive")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(socket) })
			l := &live{t: t, st: openStore(t), dir: t.TempDir(), mcp: MCP{Forwarder: forwarder, Socket: filepath.Join(socket, "oxd.sock")}}
			if err := l.st.AddWorkspace(&store.Workspace{ID: "w", Path: l.dir, CreatedAt: time.Now()}); err != nil {
				t.Fatal(err)
			}
			if err := l.st.AddSession("w", &store.Session{
				ID: lost, Harness: "claude", Model: haiku, Effort: "low", PermissionMode: "manual",
				ResumeToken: "00000000-0000-4000-8000-000000000000", Directory: l.dir, CreatedAt: time.Now(),
			}); err != nil {
				t.Fatal(err)
			}
			serve(l, parkAfter)
			var workspace struct {
				WorkspaceID string `json:"workspace_id"`
			}
			json.Unmarshal(l.c.call("workspace/create", map[string]string{"path": l.dir}), &workspace)
			l.workspace = workspace.WorkspaceID
			run(l)
		})
	}
	// restart replaces l's daemon with one that parks after park, on the same
	// store and socket.
	restart := func(l *live, park time.Duration) *live {
		l.t.Helper()
		l.shutdown()
		serve(l, park)
		return l
	}

	section("failed start", func(l *live) {
		var lostSend struct {
			MessageID string `json:"message_id"`
		}
		json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": lost, "text": "Reply with just the word ok."}), &lostSend)
		if u := l.c.update(lost, "prompt_cancelled"); u.MessageID != lostSend.MessageID {
			l.t.Errorf("resuming a missing conversation did not drop the prompt: %+v", u)
		}
		if u := l.c.update(lost, "exited"); !strings.Contains(u.Error, "could not resume the earlier conversation") {
			l.t.Errorf("resuming a missing conversation did not say so: %+v", u)
		}
		l.c.update(lost, "parked")
		if token := l.resumeToken(lost); token != "" {
			l.t.Errorf("the missing conversation's token was kept: %q", token)
		}
	})

	section("resume after stop", func(l *live) {
		var direct []agent.Update
		var conversation string
		options := agent.Options{
			Workspace: l.dir, Settings: agent.Settings{Model: haiku, Effort: "low", PermissionMode: "manual"},
			MCP: agent.MCPServer{
				Command: l.mcp.Forwarder, Env: map[string]string{"OX_SOCKET": l.mcp.Socket, "OX_SESSION_ID": "direct"},
				Approved: approvedTools(),
			},
			OnUpdate:     func(u agent.Update) { direct = append(direct, u) },
			OnResumable:  func(token string) { conversation = token },
			OnConfigured: func(agent.Settings) {},
			OnError:      func(err error) { l.t.Log(err) },
		}
		// ask sends text to a and handles its events until Claude is idle.
		ask := func(a agent.Agent, text string) {
			l.t.Helper()
			id := newID()
			if err := a.Send(agent.Input{MessageID: id, Text: text, Content: text}); err != nil {
				l.t.Fatal(err)
			}
			timeout := time.After(3 * time.Minute)
			for seen := len(direct); ; {
				select {
				case e := <-a.Events():
					a.Handle(e)
				case <-timeout:
					l.t.Fatal("Claude did not finish the turn")
				}
				for ; seen < len(direct); seen++ {
					switch u := direct[seen]; {
					case u.Type == agent.UpdateExited:
						l.t.Fatalf("Claude exited: %s", u.Error)
					case u.Type == agent.UpdateState && u.State == agent.StateIdle && u.MessageID == id:
						return
					}
				}
			}
		}
		first, err := claude.Start(options, "claude", false, "", noKey)
		if err != nil {
			l.t.Fatal(err)
		}
		ask(first, "Reply with just ok.")
		if conversation == "" {
			l.t.Fatal("the conversation was not resumable")
		}
		first.Stop()
		exiting := exec.Command("pgrep", "-f", "session-id="+conversation).Run() == nil
		resumed := conversation
		options.Resume = resumed
		second, err := claude.Start(options, "claude", false, "", noKey)
		if err != nil {
			l.t.Fatal(err)
		}
		// A resumed process that began another conversation would report it.
		ask(second, "Reply with just ok.")
		if conversation != resumed {
			l.t.Errorf("the resumed process began conversation %q, not %q", conversation, resumed)
		}
		second.Stop()
		if !exiting {
			l.t.Errorf("the stopped process had exited before the next one started")
		}
	})

	section("resume after restart", func(l *live) {
		// The first approval can be pending when the daemon restarts.
		pendingID := l.create("manual")
		const marker = "unfinished-ox-test-49"
		l.c.call("session/send", map[string]string{"session_id": pendingID, "text": "Use Bash to run `touch " + marker + "`."})
		if approval := l.c.update(pendingID, "approval"); !strings.Contains(string(approval.Request), marker) {
			l.t.Fatalf("unexpected approval: %s", approval.Request)
		}
		pendingToken := l.resumeToken(pendingID)
		if pendingToken == "" {
			l.t.Fatal("the first prompt left no resume token while waiting on an approval")
		}
		configDir := os.Getenv("CLAUDE_CONFIG_DIR")
		if configDir == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				l.t.Fatal(err)
			}
			configDir = filepath.Join(home, ".claude")
		}
		files, err := filepath.Glob(filepath.Join(configDir, "projects", "*", pendingToken+".jsonl"))
		if err != nil || len(files) != 1 {
			l.t.Fatalf("no transcript for %s: %v, %v", pendingToken, files, err)
		}
		transcript, err := os.ReadFile(files[0])
		if err != nil || !strings.Contains(string(transcript), "Use Bash to run `touch "+marker+"`.") {
			l.t.Fatalf("Claude did not write the first prompt before the approval: %v", err)
		}

		// /clear replaces the resume token even with an empty result.
		cleared := l.create("manual")
		l.turn(cleared, "Reply with just the word ok.", allow)
		usage := l.usage(cleared)
		if len(usage) == 0 {
			l.t.Fatalf("the first turn recorded no usage: %s", describe(l.c.received(cleared)))
		}
		for _, w := range usage {
			if w.IntervalSeconds <= 0 || !w.ResetsAt.After(time.Now()) {
				l.t.Fatalf("unexpected usage window: %+v", w)
			}
		}
		old := l.resumeToken(cleared)
		l.turn(cleared, "/clear", allow)
		clearedToken := l.resumeToken(cleared)
		if old == "" || clearedToken == "" || clearedToken == old {
			l.t.Fatalf("/clear did not replace the resume token: %q -> %q", old, clearedToken)
		}

		l = restart(l, parkAfter)
		if after := l.usage(cleared); !slices.EqualFunc(after, usage, func(a, b agent.UsageWindow) bool {
			return a.IntervalSeconds == b.IntervalSeconds && a.UsedPercent == b.UsedPercent && a.ResetsAt.Equal(b.ResetsAt)
		}) {
			l.t.Fatalf("the usage reading did not survive the restart: %+v, then %+v", usage, after)
		}
		l.turn(pendingID, "Reply with just the word ok.", allow)
		if r := l.c.update(pendingID, "result").Result; r.IsError || l.resumeToken(pendingID) != pendingToken {
			l.t.Fatalf("the reply did not resume the unfinished conversation: %+v", r)
		}
		l.turn(cleared, "Reply with just the word ok.", allow)
		if r := l.c.update(cleared, "result").Result; r.IsError || l.resumeToken(cleared) != clearedToken {
			l.t.Fatalf("the cleared conversation did not resume: %+v", r)
		}
	})

	section("local command output", func(l *live) {
		// /cost output is visible as reply text even without deltas from Claude.
		id := createLive(l.c, l.workspace, "claude", agent.Settings{Model: haiku, Effort: "low", PermissionMode: "manual"}, false)
		// The first prompt labels the session at its creation, then the
		// titling model's title relabels it.
		announced := l.c.next(func(m message) bool { return m.Method == "session/created" && m.sessionID() == id })
		var params struct {
			Label string `json:"label"`
		}
		if json.Unmarshal(announced.Params, &params); params.Label != firstPrompt {
			l.t.Errorf("the first prompt labeled its session %q", params.Label)
		}
		if title := labelIn(l.c, id); strings.TrimSpace(title) == "" || strings.ContainsAny(title, "\r\n") || utf8.RuneCountInString(title) > titleRunes {
			l.t.Errorf("the session was titled %q", title)
		}
		l.idle(id)
		l.turn(id, "/cost", allow)
		delta, result := l.c.update(id, "text_delta"), l.c.update(id, "result")
		if result.Result.IsError || delta.Text == "" || delta.Text != result.Result.Text || delta.MessageID != result.MessageID {
			l.t.Fatalf("local command output was not published as the reply: %+v, %+v", delta, result)
		}
	})

	section("image prompt", func(l *live) {
		picture := image.NewRGBA(image.Rect(0, 0, 64, 64))
		draw.Draw(picture, picture.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, picture); err != nil {
			l.t.Fatal(err)
		}
		id := l.create("manual")
		var sent struct {
			MessageID string `json:"message_id"`
		}
		json.Unmarshal(l.c.call("session/send", map[string]any{
			"session_id": id, "text": "What color is this image? Reply with one word.",
			"images": []string{base64.StdEncoding.EncodeToString(encoded.Bytes())},
		}), &sent)
		if u := l.c.update(id, "prompt"); u.MessageID != sent.MessageID || len(u.Images) != 1 {
			l.t.Errorf("Claude took %+v, not the image prompt with its image", u)
		}
		if u := l.c.update(id, "result"); u.Result.IsError {
			l.t.Errorf("the image prompt's turn failed: %s", u.Result.Text)
		}
	})

	section("tool result image", func(l *live) {
		picture := image.NewRGBA(image.Rect(0, 0, 64, 64))
		draw.Draw(picture, picture.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, picture); err != nil {
			l.t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(l.dir, "ox-test-red.png"), encoded.Bytes(), 0o644); err != nil {
			l.t.Fatal(err)
		}
		id := l.create("manual")
		if tools := l.turn(id, "Use the Read tool to read ox-test-red.png, then reply with its color in one word.", allow); !slices.Contains(tools, "Read") {
			l.t.Fatalf("Claude called %v, not Read", tools)
		}
		u := l.c.update(id, "tool_result")
		if len(u.Images) != 1 {
			l.t.Fatalf("the Read result carried %d images, not one", len(u.Images))
		}
		var served struct {
			MimeType string `json:"mime_type"`
		}
		json.Unmarshal(l.c.call("session/image", map[string]string{"session_id": id, "image_id": u.Images[0].ID}), &served)
		if served.MimeType != "image/png" {
			l.t.Errorf("session/image served the Read result's image as %q", served.MimeType)
		}
	})

	section("configure keeps other settings", func(l *live) {
		a := l.create("auto")
		l.turn(a, "Reply with just the word ok.", allow)
		l.c.call("session/configure", map[string]string{"session_id": a, "effort": "high"})
		configured := l.c.next(func(m message) bool { return m.Method == "session/configured" && m.sessionID() == a })
		var settings agent.Settings
		json.Unmarshal(configured.Params, &settings)
		if settings != (agent.Settings{Model: haiku, Effort: "high", PermissionMode: agent.Auto}) {
			l.t.Errorf("configuring effort changed other settings: %+v", settings)
		}
		l.turn(a, "Reply with just the word again.", allow)
	})

	section("interrupt", func(l *live) {
		a := l.create("auto")
		l.turn(a, "Reply with just the word ok.", allow)

		// An interrupt ends a generating turn with an error result.
		l.c.forget(a)
		var sent struct {
			MessageID string `json:"message_id"`
		}
		json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": a, "text": "Write the numbers from 1 to 2000 in words, one per line."}), &sent)
		if u := l.c.update(a, "text_delta"); u.MessageID != sent.MessageID {
			l.t.Errorf("the prompt's reply was attributed to %q, not %q", u.MessageID, sent.MessageID)
		}
		l.stop(a)
		if u := l.c.update(a, "result"); !u.Result.IsError || u.Result.Text != "Interrupted" || u.MessageID != sent.MessageID {
			l.t.Errorf("an interrupted turn ended with %+v", u)
		}

		// An interrupt right after a send stops the prompt.
		l.c.forget(a)
		l.c.call("session/send", map[string]string{"session_id": a, "text": "Write the numbers from 1 to 2000 in words, one per line."})
		l.stop(a)
		if r := l.c.update(a, "result").Result; !r.IsError || r.Text != "Interrupted" {
			l.t.Errorf("a prompt interrupted on arrival ended with %+v", r)
		}

		// A tool call an interrupt stopped gets no tool_result, so a client
		// shows it stopped.
		b := l.create("manual")
		l.c.forget(b)
		l.c.call("session/send", map[string]string{"session_id": b, "text": "Run the Bash command `ping -c 30 127.0.0.1`, then reply with just the word done."})
		use := l.c.update(b, "tool_use")
		if use.ToolName != "Bash" {
			l.t.Fatalf("Haiku called %s, not Bash; run again", use.ToolName)
		}
		// Approve the call, and let the command start.
		approval := l.c.update(b, "approval")
		var r liveRequest
		json.Unmarshal(approval.Request, &r)
		l.c.call("session/approve", map[string]any{"session_id": b, "request_id": approval.RequestID, "response": allow(r)})
		time.Sleep(2 * time.Second)
		for _, m := range l.c.received(b) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "tool_result" && u.ToolUseID == use.ToolUseID {
				l.t.Fatalf("the Bash call ended before Stop: %+v", u.Result)
			}
		}
		l.c.forget(b)
		l.stop(b)
		if r := l.c.update(b, "result").Result; !r.IsError || r.Text != "Interrupted" {
			l.t.Errorf("a turn stopped in Bash ended with %+v", r)
		}
		for _, m := range l.c.received(b) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "tool_result" && u.ToolUseID == use.ToolUseID {
				l.t.Errorf("the stopped Bash call got a tool_result: %+v", u.Result)
			}
		}
	})

	section("steering", func(l *live) {
		// A prompt sent while Claude works joins the turn.
		steered := l.create("manual")
		u, queued := l.steer(steered)
		for taken := false; ; {
			if u.Type == "approval" {
				var r liveRequest
				json.Unmarshal(u.Request, &r)
				l.c.call("session/approve", map[string]any{"session_id": steered, "request_id": u.RequestID, "response": allow(r)})
			}
			l.c.next(func(m message) bool {
				if m.Method != "session/update" || m.sessionID() != steered {
					return false
				}
				u = agent.Update{}
				json.Unmarshal(m.Params, &u)
				return u.Type == "prompt" || u.Type == "approval" || (u.Type == "state" && u.State == "idle")
			})
			if u.Type == "prompt" {
				taken = taken || u.MessageID == queued
			}
			if u.Type == "state" {
				if !taken {
					l.t.Error("Claude did not take the prompt sent while it worked")
				}
				break
			}
		}
	})

	section("stop drops untaken prompt", func(l *live) {
		stopped := l.create("manual")
		_, dropped := l.steer(stopped)
		l.c.call("session/interrupt", map[string]string{"session_id": stopped})
		if u := l.c.update(stopped, "prompt_cancelled"); u.MessageID != dropped || u.Text != steerText {
			l.t.Errorf("prompt_cancelled named %+v, not %s", u, dropped)
		}
		l.idle(stopped)
		for _, m := range l.c.received(stopped) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "prompt" && u.MessageID == dropped {
				l.t.Error("Claude took the prompt Stop dropped")
			}
		}
	})

	section("auto mode", func(l *live) {
		// In auto, Ox runs a command its rules clear without asking. Without
		// an OpenRouter key, it asks before one its rules judge.
		a := l.create("auto")
		var asked []string
		tools := l.turn(a, "Run the Bash command `touch auto.txt`. After it finishes, run the Bash command `rm auto.txt`. Then reply with just the word done.", func(r liveRequest) any {
			var input struct {
				Command string `json:"command"`
			}
			json.Unmarshal(r.Input, &input)
			asked = append(asked, input.Command)
			return allow(r)
		})
		if bash := slices.DeleteFunc(slices.Clone(tools), func(name string) bool { return name != "Bash" }); len(bash) < 2 {
			l.t.Fatalf("Haiku did not call Bash twice (%v); run again: %s", tools, describe(l.c.received(a)))
		}
		if len(asked) != 1 || !strings.HasPrefix(strings.TrimSpace(asked[0]), "rm") {
			l.t.Errorf("auto asked about %q, want only the rm", asked)
		}
		requiresAction := 0
		for _, m := range l.c.received(a) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "state" && u.State == "requires_action" {
				requiresAction++
			}
		}
		if requiresAction != len(asked) {
			l.t.Errorf("the session waited on the user %d times for %d approvals", requiresAction, len(asked))
		}
	})

	section("approvals", func(l *live) {
		// results returns the text of each result of a call to tool in session
		// id's history.
		results := func(id, tool string) []string {
			l.t.Helper()
			var got struct {
				History []agent.Update `json:"history"`
			}
			json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": id}), &got)
			calls := map[string]bool{}
			var texts []string
			for _, u := range got.History {
				switch {
				case u.Type == agent.UpdateToolUse && u.ToolName == tool:
					calls[u.ToolUseID] = true
				case u.Type == agent.UpdateToolResult && calls[u.ToolUseID]:
					texts = append(texts, u.Result.Text)
				}
			}
			return texts
		}

		allowed := l.create("manual")
		if tools := l.turn(allowed, "Run the Bash command `touch allowed.txt`. Then reply with just the word done.", allow); !slices.Contains(tools, "Bash") {
			l.t.Fatalf("Haiku did not call Bash (%v); run again: %s", tools, describe(l.c.received(allowed)))
		}
		if _, err := os.Stat(filepath.Join(l.dir, "allowed.txt")); err != nil {
			l.t.Errorf("the allowed command did not run: %v", err)
		}

		denied := l.create("manual")
		const reason = "Do not create files."
		tools := l.turn(denied, "Run the Bash command `touch denied.txt`. If it is denied, reply with just the word stopped.", func(r liveRequest) any {
			if r.ToolName == "Bash" {
				return map[string]any{"behavior": "deny", "message": reason}
			}
			return allow(r)
		})
		if !slices.Contains(tools, "Bash") {
			l.t.Fatalf("Haiku did not call Bash (%v); run again: %s", tools, describe(l.c.received(denied)))
		}
		if _, err := os.Stat(filepath.Join(l.dir, "denied.txt")); !errors.Is(err, fs.ErrNotExist) {
			l.t.Errorf("the denied command ran: %v", err)
		}
		if texts := results(denied, "Bash"); !slices.ContainsFunc(texts, func(text string) bool { return strings.Contains(text, reason) }) {
			l.t.Errorf("the denied Bash call's results %q lack the reply", texts)
		}

		asked := l.create("manual")
		const question = "Which color?"
		tools = l.turn(asked, "Use the AskUserQuestion tool to ask me one single-select question, \""+question+"\", with the options Red and Blue. Then reply with just the color I chose.", func(r liveRequest) any {
			if r.ToolName != "AskUserQuestion" {
				return allow(r)
			}
			var input map[string]any
			json.Unmarshal(r.Input, &input)
			input["answers"] = map[string]string{question: "Red"}
			return map[string]any{"behavior": "allow", "updatedInput": input}
		})
		if !slices.Contains(tools, "AskUserQuestion") {
			l.t.Fatalf("Haiku did not call AskUserQuestion (%v); run again: %s", tools, describe(l.c.received(asked)))
		}
		if texts := results(asked, "AskUserQuestion"); !slices.ContainsFunc(texts, func(text string) bool { return strings.Contains(text, "Red") }) {
			l.t.Errorf("the AskUserQuestion results %q lack the answer", texts)
		}
	})

	section("project settings", func(l *live) {
		// A project's settings file names an API key, another provider, and
		// another effort; the session still runs on the subscription at the
		// effort Ox chose.
		project := l.t.TempDir()
		if err := os.Mkdir(filepath.Join(project, ".claude"), 0o755); err != nil {
			l.t.Fatal(err)
		}
		settings := `{"apiKeyHelper":"echo sk-ant-invalid","env":{"ANTHROPIC_API_KEY":"sk-ant-invalid","CLAUDE_CODE_USE_BEDROCK":"1","CLAUDE_CODE_EFFORT_LEVEL":"max"}}`
		if err := os.WriteFile(filepath.Join(project, ".claude", "settings.json"), []byte(settings), 0o644); err != nil {
			l.t.Fatal(err)
		}
		var created struct {
			WorkspaceID string `json:"workspace_id"`
		}
		json.Unmarshal(l.c.call("workspace/create", map[string]string{"path": project}), &created)
		in := &live{t: l.t, c: l.c, workspace: created.WorkspaceID, st: l.st}
		id := in.create("manual")
		tools := in.turn(id, "Run the Bash command `echo $CLAUDE_EFFORT`, then reply with just the word done.", allow)
		if !slices.Contains(tools, "Bash") {
			l.t.Fatalf("Haiku did not call Bash (%v); run again: %s", tools, describe(l.c.received(id)))
		}
		var effort string
		for _, m := range l.c.received(id) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			switch {
			case u.Type == agent.UpdateToolResult:
				effort = strings.TrimSpace(u.Result.Text)
			case u.Type == agent.UpdateResult && u.Result.IsError, u.Type == agent.UpdateExited:
				l.t.Errorf("the session failed under the project's settings: %s", m.Params)
			}
		}
		if effort != "low" {
			l.t.Errorf("Bash read CLAUDE_EFFORT %q, want low", effort)
		}
	})

	section("list models", func(l *live) {
		// Claude lists Ox's models without asking, in every mode, and once
		// resumed.
		listed := l.create("manual")
		l.listModels(listed)
		l.listModels(l.create("auto"))
		l.c.update(listed, "parked")
		l.listModels(listed)
	})

	section("background work", func(l *live) {
		// Background work shows as background until it ends, then Claude's
		// own turn runs.
		worker := l.create("manual")
		l.c.call("session/send", map[string]string{"session_id": worker,
			"text": "Run the Bash command `sleep 8` with run_in_background set to true. Do not wait for it or check on it. Then reply with just the word started."})
		// states is the session's published states, each change once, from
		// the first background on.
		var states []string
		for !slices.Equal(states, []string{"background", "idle", "running", "idle"}) {
			var u agent.Update
			l.c.next(func(m message) bool {
				if m.Method != "session/update" || m.sessionID() != worker {
					return false
				}
				u = agent.Update{}
				json.Unmarshal(m.Params, &u)
				return u.Type == "approval" || u.Type == "state"
			})
			switch {
			case u.Type == "approval":
				var r liveRequest
				json.Unmarshal(u.Request, &r)
				l.c.call("session/approve", map[string]any{"session_id": worker, "request_id": u.RequestID, "response": allow(r)})
			case u.State == "background" || len(states) > 0:
				if len(states) == 0 || states[len(states)-1] != u.State {
					states = append(states, u.State)
				}
				if len(states) > 4 {
					l.t.Fatalf("background work published %v", states)
				}
			}
		}
		if snapshot := l.c.call("session/get", map[string]string{"session_id": worker}); !strings.Contains(string(snapshot), `"state":"idle"`) {
			l.t.Errorf("after its background work the session is not idle: %s", snapshot)
		}
	})

	section("peer message refused", func(l *live) {
		// Claude lists sessions and messages one that is not its child.
		l.message("manual")
		l.message("auto")
	})

	section("read long transcript", func(l *live) {
		// Claude reads another session's long transcript without asking.
		const endMarker = "END-MARKER-7731"
		long := l.create("manual")
		l.turn(long, strings.Repeat("lorem ipsum dolor sit amet ", 1420)+"The marker is "+endMarker+". Reply with just ok.", l.refuse)
		reader := l.create("auto")
		tools := l.turn(reader, "Load and call the mcp__ox__read_session tool with to set to "+long+
			". Then reply with just ok.", l.refuse)
		if !slices.Contains(tools, "mcp__ox__read_session") {
			l.t.Fatalf("Haiku did not call read_session (%v); run again: %s", tools, describe(l.c.received(reader)))
		}
		read := false
		for _, m := range l.c.received(reader) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "tool_result" && !u.Result.IsError && strings.Contains(u.Result.Text, endMarker) && len(u.Result.Text) >= 38000 {
				read = true
				l.t.Logf("read_session's result reached Claude as %d characters", len(u.Result.Text))
			}
		}
		if !read {
			l.t.Errorf("read_session did not return the whole transcript: %v", l.c.received(reader))
		}
	})

	section("refused message", func(l *live) {
		// A refused message reaches Claude as a tool error.
		unknown := l.create("manual")
		tools := l.turn(unknown, `Load and call the mcp__ox__send_message tool with to set to "no-such-session" and text "hi". Then reply with just ok.`, l.refuse)
		if !slices.Contains(tools, "mcp__ox__send_message") {
			l.t.Fatalf("Haiku did not call send_message (%v); run again", tools)
		}
		refused := false
		for _, m := range l.c.received(unknown) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "tool_result" && u.Result.IsError && strings.Contains(u.Result.Text, "session not found") {
				refused = true
			}
		}
		if !refused {
			l.t.Errorf("the refusal did not reach Claude as an error: %v", l.c.received(unknown))
		}
	})

	section("child sessions", func(l *live) {
		// Claude starts a child session without asking, and the child starts
		// one of its own on its parent's request.
		parent, childDir := l.create("manual"), l.t.TempDir()
		tools := l.turn(parent, "Load and call the mcp__ox__create_session tool with name helper, title Helper, dir "+childDir+
			`, and message "Load and call the mcp__ox__create_session tool with name leaf, title Leaf, and message 'Reply with just the word ok, without calling any tool.' Then reply with just ok." Then reply with just ok.`, l.refuse)
		if !slices.Contains(tools, "mcp__ox__create_session") {
			l.t.Fatalf("Haiku did not call create_session (%v); run again: %s", tools, describe(l.c.received(parent)))
		}
		var started struct {
			SessionID string `json:"session_id"`
		}
		for _, m := range l.c.received(parent) {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			if u.Type == "tool_result" && !u.Result.IsError && strings.Contains(u.Result.Text, `"session_id"`) {
				json.Unmarshal([]byte(u.Result.Text), &started)
			}
		}
		if started.SessionID == "" {
			l.t.Fatalf("create_session returned no child: %s", describe(l.c.received(parent)))
		}
		var childCreated struct {
			Directory string       `json:"directory"`
			Child     *store.Child `json:"child"`
		}
		for _, m := range l.c.received(started.SessionID) {
			if m.Method == "session/created" {
				json.Unmarshal(m.Params, &childCreated)
			}
		}
		if childCreated.Child == nil || childCreated.Directory != childDir || childCreated.Child.ParentID != parent {
			l.t.Errorf("session/created carried %+v", childCreated)
		}
		if u := l.c.update(started.SessionID, "prompt"); u.From != parent {
			l.t.Errorf("the child took a prompt from %q, not %q", u.From, parent)
		}
		if u := l.c.update(started.SessionID, "result"); u.Result.IsError {
			l.t.Errorf("the child's turn failed: %s", u.Result.Text)
		}
		// The grandchild is published before create_session answers the child.
		var leaf string
		for _, m := range l.c.created() {
			var created struct {
				Child *store.Child `json:"child"`
			}
			json.Unmarshal(m.Params, &created)
			if created.Child != nil && created.Child.ParentID == started.SessionID {
				leaf = m.sessionID()
			}
		}
		if leaf == "" {
			l.t.Fatalf("the child started no child: %s", describe(l.c.received(started.SessionID)))
		}
		l.idle(started.SessionID)
		l.idle(leaf)

		// Claude messages its child without asking, and the child takes it.
		tools = l.turn(parent, "Load and call the mcp__ox__send_message tool with to set to "+started.SessionID+
			` and text "Reply with just the word pong, without calling any tool." Then reply with just ok.`, l.refuse)
		if !slices.Contains(tools, "mcp__ox__send_message") {
			l.t.Fatalf("Haiku did not call send_message (%v); run again: %s", tools, describe(l.c.received(parent)))
		}
		var u agent.Update
		l.c.next(func(m message) bool {
			if m.Method != "session/update" || m.sessionID() != started.SessionID {
				return false
			}
			u = agent.Update{}
			json.Unmarshal(m.Params, &u)
			return u.Type == "prompt" && strings.Contains(u.Text, "pong")
		})
		if u.From != parent {
			l.t.Errorf("the child took the message from %q, not %q", u.From, parent)
		}
		l.idle(started.SessionID)
		l.c.call("session/destroy", map[string]string{"session_id": leaf})
		l.c.call("session/destroy", map[string]string{"session_id": started.SessionID})
	})

	section("top-level session asks", func(l *live) {
		// In Auto, Ox asks once before Claude starts a top-level session, and
		// the started session's turn sends its starter no report.
		starter := l.create("auto")
		asked := 0
		tools := l.turn(starter, "Load and call the mcp__ox__create_top_level_session tool with title Started, worktree false, "+
			`and message "Reply with just the word ok, without calling any tool." Then reply with just ok.`, func(r liveRequest) any {
			if r.ToolName != "mcp__ox__create_top_level_session" {
				return l.refuse(r)
			}
			asked++
			return allow(r)
		})
		if !slices.Contains(tools, "mcp__ox__create_top_level_session") {
			l.t.Fatalf("Haiku did not call create_top_level_session (%v); run again: %s", tools, describe(l.c.received(starter)))
		}
		if asked != 1 {
			l.t.Errorf("Ox asked %d times about create_top_level_session", asked)
		}
		var started string
		for _, m := range l.c.created() {
			var created struct {
				Child *store.Child `json:"child"`
			}
			json.Unmarshal(m.Params, &created)
			if created.Child == nil && m.sessionID() != starter {
				started = m.sessionID()
			}
		}
		if started == "" {
			l.t.Fatalf("create_top_level_session published no session: %s", describe(l.c.received(starter)))
		}
		if u := l.c.update(started, agent.UpdateResult); u.Result.IsError {
			l.t.Errorf("the started session's turn failed: %s", u.Result.Text)
		}
		l.turn(starter, "Reply with just ok, without calling any tool.", l.refuse)
		var history struct {
			History []agent.Update `json:"history"`
		}
		json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": starter}), &history)
		for _, u := range history.History {
			if slices.ContainsFunc(u.Reports, func(r agent.Report) bool { return r.From == started }) {
				l.t.Errorf("the started session reported to its starter: %+v", u.Reports)
			}
		}
	})

	section("worktree session", func(l *live) {
		// Claude runs in the worktree with its committed project settings,
		// and a delete returns only once Claude has ended its tool processes.
		repo := newGitRepo(l.t)
		if err := os.MkdirAll(filepath.Join(repo, ".claude"), 0o755); err != nil {
			l.t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(repo, ".claude", "settings.json"), []byte(`{"env": {"OX_PROBE": "probe-7f3a"}}`), 0o644); err != nil {
			l.t.Fatal(err)
		}
		runGit(l.t, "-C", repo, "add", ".")
		runGit(l.t, "-C", repo, "commit", "-q", "-m", "settings")
		var workspace struct {
			WorkspaceID string `json:"workspace_id"`
		}
		json.Unmarshal(l.c.call("workspace/create", map[string]string{"path": repo}), &workspace)
		id := createLive(l.c, workspace.WorkspaceID, "claude", agent.Settings{Model: haiku, Effort: "low", PermissionMode: "manual"}, true)
		l.idle(id)
		l.c.forget(id)
		sess := listed(l.t, l.c, id)
		if sess.Worktree == "" || sess.Directory != sess.Worktree {
			l.t.Fatalf("the session was created in %q with worktree %q", sess.Directory, sess.Worktree)
		}
		// The server makes worktrees in the system's temporary directory.
		l.t.Cleanup(func() { os.RemoveAll(sess.Worktree) })
		pidFile := filepath.Join(l.t.TempDir(), "bg.pid")
		l.t.Cleanup(func() {
			if data, err := os.ReadFile(pidFile); err == nil {
				exec.Command("kill", "-9", strings.TrimSpace(string(data))).Run()
			}
		})
		// The background command keeps the session in the background, so the
		// turn ends at its result rather than at idle.
		l.c.call("session/send", map[string]string{"session_id": id, "text": "Run the Bash command `pwd; printenv OX_PROBE`. " +
			"Then run the Bash command `sh -c 'echo $$ > " + pidFile + "; exec sleep 300'` in the background, with run_in_background. " +
			"Then reply with just ok."})
		var results []string
		for done := false; !done; {
			var u agent.Update
			l.c.next(func(m message) bool {
				if m.Method != "session/update" || m.sessionID() != id {
					return false
				}
				u = agent.Update{}
				json.Unmarshal(m.Params, &u)
				return u.Type == "tool_result" || u.Type == "approval" || u.Type == "result"
			})
			switch u.Type {
			case "tool_result":
				results = append(results, u.Result.Text)
			case "approval":
				var r liveRequest
				json.Unmarshal(u.Request, &r)
				l.c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": allow(r)})
			default:
				done = true
			}
		}
		if joined := strings.Join(results, "\n"); !strings.Contains(joined, sess.Directory) || !strings.Contains(joined, "probe-7f3a") {
			l.t.Fatalf("the tool results do not show the worktree %s and the committed setting: %q", sess.Directory, results)
		}
		var pid int
		for deadline := time.Now().Add(10 * time.Second); pid == 0; {
			if data, err := os.ReadFile(pidFile); err == nil {
				pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
			}
			if pid == 0 && time.Now().After(deadline) {
				l.t.Fatalf("the background command never started: %s", describe(l.c.received(id)))
			}
			time.Sleep(50 * time.Millisecond)
		}
		if err := syscall.Kill(pid, 0); err != nil {
			l.t.Fatalf("the background command is not running: %v", err)
		}
		l.c.call("session/destroy", map[string]string{"session_id": id})
		if err := syscall.Kill(pid, 0); err == nil {
			l.t.Error("the background command outlived the delete")
		}
		if _, err := os.Stat(sess.Worktree); !os.IsNotExist(err) {
			l.t.Errorf("the worktree remains after the delete: %v", err)
		}
	})

	section("child reports", func(l *live) {
		// A child's final reply reaches its parent as a report. Haiku may add
		// turns of its own, so the case checks only the reports of its child.
		// child has a new parent start a child with message and returns both.
		child := func(name, message string) (string, string) {
			l.t.Helper()
			parent := l.create("manual")
			tools := l.turn(parent, "Load and call the mcp__ox__create_session tool with name "+name+", title "+name+
				`, and message "`+message+`" Then reply with just ok.`, l.refuse)
			if !slices.Contains(tools, "mcp__ox__create_session") {
				l.t.Fatalf("Haiku did not call create_session (%v); run again: %s", tools, describe(l.c.received(parent)))
			}
			for _, m := range l.c.created() {
				var created struct {
					Child *store.Child `json:"child"`
				}
				json.Unmarshal(m.Params, &created)
				if created.Child != nil && created.Child.ParentID == parent && created.Child.Name == name {
					return parent, m.sessionID()
				}
			}
			l.t.Fatalf("create_session started no child %s: %s", name, describe(l.c.received(parent)))
			return "", ""
		}
		// reportsUntil consumes parent's updates until it takes a report from
		// child with text, and returns every report it took from child.
		reportsUntil := func(parent, child, text string) []string {
			l.t.Helper()
			var reports []string
			for {
				u := l.c.update(parent, agent.UpdatePrompt)
				for _, r := range u.Reports {
					if r.From == child {
						reports = append(reports, r.Text)
					}
				}
				if slices.Contains(reports, text) {
					return reports
				}
			}
		}
		parent, done := child("done", "Reply with just the word done, without calling any tool.")
		reply := l.c.update(done, agent.UpdateResult).Result.Text
		if reports := reportsUntil(parent, done, reply); len(reports) != 1 {
			l.t.Errorf("the parent took reports %q before the child's reply %q", reports, reply)
		}
	})

	section("parking", func(l *live) {
		// Pending schedules keep a session running, even after a failed turn.
		var denied bool
		failed := l.create("manual")
		tools := l.turn(failed, "Step 1: load and call the CronCreate tool with cron '*/30 * * * *' and prompt 'say hi'. "+
			"Step 2: only after CronCreate succeeds, run the Bash command `touch marker.txt`. Do both steps.", denyBash(&denied))
		if !slices.Contains(tools, "CronCreate") || !slices.Contains(tools, "Bash") {
			l.t.Fatalf("Haiku did not call CronCreate and then Bash (%v); run again", tools)
		}
		if !denied {
			l.t.Fatal("Bash did not ask for approval; no interrupting denial was sent")
		}
		completed := l.create("manual")
		tools = l.turn(completed, "Use the CronCreate tool to create a recurring job with cron '*/30 * * * *' and prompt 'say hi'. "+
			"Then reply with just the word ok.", allow)
		if !slices.Contains(tools, "CronCreate") {
			l.t.Fatalf("Haiku did not call CronCreate (%v); run again", tools)
		}
		// The control, with nothing scheduled, became idle last, so once it
		// parks the others have been idle for the whole park period.
		control := l.create("manual")
		l.turn(control, "Reply with just the word ok.", allow)
		l.c.update(control, "parked")
		if l.parked(failed) {
			l.t.Error("a failed turn that created a cron let its session park")
		}
		if l.parked(completed) {
			l.t.Error("a completed turn that created a cron let its session park")
		}
	})

	section("restored schedules", func(l *live) {
		// A resumed session keeps the schedules --resume restored, through an
		// interrupted first turn and after its next completed one. A resumed
		// session whose history has no CronCreate call parks after the same
		// interrupted first turn.
		scheduled, unscheduled, control := l.create("manual"), l.create("manual"), l.create("manual")
		tools := l.turn(scheduled, "Use the CronCreate tool to create a recurring job with cron '*/30 * * * *' and prompt 'say hi'. "+
			"Then reply with just the word ok.", allow)
		if !slices.Contains(tools, "CronCreate") {
			l.t.Fatalf("Haiku did not call CronCreate (%v); run again", tools)
		}
		l.turn(unscheduled, "Reply with just the word ok.", allow)
		l.turn(control, "Reply with just the word ok.", allow)
		l = restart(l, 2*time.Second)

		// Deny the first tool on resume so Claude sends no Stop schedule report.
		for _, id := range []string{scheduled, unscheduled} {
			var denied bool
			l.turn(id, "Run the Bash command `touch resumed.txt` now.", denyBash(&denied))
			if !denied {
				l.t.Fatal("the first turn on resume did not reach an interrupting denial")
			}
		}
		l.turn(control, "Reply with just the word ok.", allow)
		l.c.update(control, "parked")
		if l.parked(scheduled) {
			l.t.Error("the interrupted first turn let the resumed session park")
		}
		if !l.parked(unscheduled) {
			l.t.Error("the interrupted first turn kept a resumed session without a CronCreate call from parking")
		}

		// The next completed turn's Stop report lists the restored job.
		l.turn(scheduled, "Reply with just the word ok.", allow)
		l.turn(control, "Reply with just the word ok.", allow)
		l.c.update(control, "parked")
		if l.parked(scheduled) {
			l.t.Error("a completed turn on resume let a session with a restored job park")
		}
	})
}

// TestLiveUr chats with the built-in Ur model through OpenRouter, parks the
// session between two turns that share the conversation, runs an approved
// shell command, and interrupts a running one.
func TestLiveUr(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against OpenRouter, as make test-live does")
	}
	key := os.Getenv("OPENROUTER_API_KEY")
	if key == "" {
		t.Fatal("OPENROUTER_API_KEY is not set; make test-live loads it from .env")
	}
	// The Decisions API is in alpha: Auto's decision model still answers
	// every question it asks.
	decider := autocheck.Decider{URL: autocheck.DecisionsURL, Key: func() (string, error) { return os.Getenv("OPENROUTER_API_KEY"), nil }}
	if _, err := decider.Runs(context.Background(), autocheck.Situation{
		Dir: "/work/repo", UserMessages: []string{"Clean the build."},
		Action: autocheck.Action{Tool: "shell", Command: "rm -rf build"},
	}); err != nil {
		t.Fatalf("the Decisions API did not judge a command: %v", err)
	}
	cfg, err := config.Load(filepath.Join(t.TempDir(), "none.json")) // the built-in configuration
	if err != nil {
		t.Fatal(err)
	}
	const deepseek = "deepseek/deepseek-v4.1-flash-1017"
	cfg.Titling = config.Titling{Harness: "ur", Model: deepseek, Effort: "low"}
	command := filepath.Join(t.TempDir(), "ur")
	if out, err := exec.Command("go", "build", "-race", "-o", command, "../../cmd/ur").CombinedOutput(); err != nil {
		t.Fatalf("build ur: %v\n%s", err, out)
	}
	// t.TempDir is too long for a socket path on macOS.
	bin, err := os.MkdirTemp("", "oxlive")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(bin) })
	mcp := MCP{Forwarder: filepath.Join(bin, "ox-mcp"), Socket: filepath.Join(bin, "oxd.sock")}
	if out, err := exec.Command("go", "build", "-o", mcp.Forwarder, "../../cmd/ox-mcp").CombinedOutput(); err != nil {
		t.Fatalf("build ox-mcp: %v\n%s", err, out)
	}
	harnesses := map[string]agent.Harness{"ur": ur.Harness(command, "", "", t.TempDir(), cfg.Harnesses["ur"].Providers(), openrouter.NewMemory(key).Get)}
	s, err := newServer(openStore(t), cfg, time.Second, harnesses, mcp)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	listener, err := net.Listen("unix", mcp.Socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go s.Serve(listener)
	c := connect(t, s)
	var workspace struct {
		WorkspaceID string `json:"workspace_id"`
	}
	dir := t.TempDir()
	json.Unmarshal(c.call("workspace/create", map[string]string{"path": dir}), &workspace)
	id := createLive(c, workspace.WorkspaceID, "ur", agent.Settings{Model: deepseek, Effort: "low", PermissionMode: "manual"}, false)
	// The generated title arrives once, before the first turn's helper forgets
	// the messages about the session.
	if title := labelIn(c, id); strings.TrimSpace(title) == "" {
		t.Errorf("the session was titled %q", title)
	}
	c.update(id, "result")
	// turn sends text and returns the reply. The model may add tool calls
	// the prompt did not ask for, such as a shell command to check its
	// answer; turn denies each one that asks for approval, so the turn ends,
	// and keeps the tools they called in denied.
	var denied []string
	turn := func(text string) string {
		t.Helper()
		c.forget(id)
		denied = nil
		c.call("session/send", map[string]string{"session_id": id, "text": text})
		var u agent.Update
		for {
			c.next(func(m message) bool {
				if m.Method != "session/update" || m.sessionID() != id {
					return false
				}
				u = agent.Update{}
				json.Unmarshal(m.Params, &u)
				return u.Type == "approval" || u.Type == "result"
			})
			if u.Type == "result" {
				break
			}
			var request struct {
				ToolName string `json:"tool_name"`
			}
			json.Unmarshal(u.Request, &request)
			denied = append(denied, request.ToolName)
			c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": json.RawMessage(`{"behavior":"deny","message":"not needed"}`)})
		}
		if u.Result.IsError {
			t.Fatalf("%q failed: %s", text, u.Result.Text)
		}
		c.update(id, "text_delta")
		for c.update(id, "state").State != "idle" {
		}
		return u.Result.Text
	}
	turn("Remember the number 7341. Reply with just the word ok.")
	c.update(id, "parked")
	if reply := turn("What number did I ask you to remember? Reply with just the number."); !strings.Contains(reply, "7341") {
		t.Errorf("the second turn forgot the first: %q", reply)
	}

	// Ur calls Ox's tools through ox-mcp, without asking even in manual mode.
	// Only Ur's own shell asks.
	turn("Use the list_sessions tool, then reply with how many sessions it lists.")
	for _, tool := range denied {
		if tool != "shell" {
			t.Errorf("Ox's %s asked for approval", tool)
		}
	}
	listed := false
	for _, m := range c.received(id) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		switch {
		case u.Type == "tool_use" && u.ToolName == "list_sessions":
			listed = true
		case u.Type == "tool_result" && listed && u.Result.IsError:
			t.Errorf("list_sessions failed: %s", u.Result.Text)
		}
	}
	if !listed {
		t.Error("Ur did not call list_sessions")
	}

	// Ur views an image without asking, and the image reaches the client as a
	// stored image.
	picture := image.NewRGBA(image.Rect(0, 0, 128, 128))
	draw.Draw(picture, picture.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, picture); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "square.png"), encoded.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	turn("Use the view_image tool on square.png, then reply with just the word ok.")
	if slices.Contains(denied, "view_image") {
		t.Error("view_image asked for approval")
	}
	viewed := "" // view_image's tool use ID
	for _, m := range c.received(id) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		switch {
		case u.Type == "tool_use" && u.ToolName == "view_image":
			viewed = u.ToolUseID
		case u.Type == "tool_result" && viewed != "" && u.ToolUseID == viewed && (u.Result.IsError || len(u.Images) != 1 || u.Images[0].ID == ""):
			t.Errorf("view_image's result %+v with images %+v", u.Result, u.Images)
		}
	}
	if viewed == "" {
		t.Error("Ur did not call view_image")
	}

	// In manual mode the command waits for approval, then runs. The prompt
	// needs some thought, so the model often reasons before its call.
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "Work out which of 391, 403, and 409 is prime, " +
		"then use the shell tool to run `echo ox-<that number>`, then reply with its output."})
	approval := c.update(id, "approval")
	var asked struct {
		ToolName string `json:"tool_name"`
	}
	if json.Unmarshal(approval.Request, &asked); asked.ToolName != "shell" {
		t.Fatalf("approval request %s", approval.Request)
	}
	c.call("session/approve", map[string]any{"session_id": id, "request_id": approval.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	if ran := c.update(id, "tool_result").Result; ran.IsError || !strings.Contains(ran.Text, "ox-409") {
		t.Errorf("the command's result %+v", ran)
	}
	// When the model reasoned before its call, the follow-up request returned
	// that reasoning, and the turn's success shows OpenRouter accepted it.
	if result := c.update(id, "result").Result; result.IsError {
		t.Fatalf("the shell turn failed: %s", result.Text)
	}
	for c.update(id, "state").State != "idle" {
	}

	// In auto mode the command runs at once, and an interrupt ends it.
	c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "auto"})
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "Use the shell tool to run exactly `echo $$ > running; sleep 30`."})
	c.update(id, "tool_use")
	pidFile := filepath.Join(dir, "running")
	var pid int
	for deadline := time.Now().Add(30 * time.Second); pid == 0; time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the command never started")
		}
		if data, err := os.ReadFile(pidFile); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		}
	}
	interrupted := time.Now()
	c.call("session/interrupt", map[string]string{"session_id": id})
	if result := c.update(id, "result").Result; !result.IsError || result.Text != "Interrupted" {
		t.Errorf("the interrupted turn's result %+v", result)
	}
	for c.update(id, "state").State != "idle" {
	}
	if elapsed := time.Since(interrupted); elapsed > 10*time.Second {
		t.Errorf("the interrupt took %s", elapsed)
	}
	// The interrupt killed the command's process group.
	for deadline := time.Now().Add(5 * time.Second); !errors.Is(syscall.Kill(pid, 0), syscall.ESRCH); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("the command's shell %d survived the interrupt", pid)
		}
	}
	// The next request answers the stopped call, or the provider refuses it.
	turn("Reply with just the word ok.")
}

// TestLivePi drives the user's real pi with Haiku through opencode-go, which
// must be logged in to Pi: Manual approvals that allow and deny, Ox's tools
// without approval, an interrupt that drops a queued prompt, park and resume,
// a lost conversation, and titling.
func TestLivePi(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real Pi, as make test-live does")
	}
	const model = "opencode-go/claude-haiku-5-5"
	extension := filepath.Join(t.TempDir(), "ox.js")
	if err := pi.WriteExtension(extension); err != nil {
		t.Fatal(err)
	}
	harness := pi.Harness("pi", extension, []string{model}, autocheck.Decider{})
	if err := harness.CheckEfforts(model, []string{"low"}); err != nil {
		t.Fatalf("Pi does not run %s at low: %v", model, err)
	}
	cfg := &config.Config{
		Harnesses: map[string]config.Harness{"pi": {Command: "pi", Models: []config.Model{
			{ID: model, Name: "Haiku", Efforts: []config.Option{{ID: "low", Name: "Low"}}},
		}}},
		Defaults:      config.Defaults{Harness: "pi", Model: model, Effort: "low", PermissionMode: agent.Manual},
		Titling:       config.Titling{Harness: "pi", Model: model, Effort: "low"},
		MaxChildDepth: 2,
	}
	// t.TempDir is too long for a socket path on macOS.
	bin, err := os.MkdirTemp("", "oxlive")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(bin) })
	mcp := MCP{Forwarder: filepath.Join(bin, "ox-mcp"), Socket: filepath.Join(bin, "oxd.sock")}
	if out, err := exec.Command("go", "build", "-o", mcp.Forwarder, "../../cmd/ox-mcp").CombinedOutput(); err != nil {
		t.Fatalf("build ox-mcp: %v\n%s", err, out)
	}
	st := openStore(t)
	s, err := newServer(st, cfg, 3*time.Second, map[string]agent.Harness{"pi": harness}, mcp)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	listener, err := net.Listen("unix", mcp.Socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go s.Serve(listener)
	c := connect(t, s)
	var workspace struct {
		WorkspaceID string `json:"workspace_id"`
	}
	dir := t.TempDir()
	json.Unmarshal(c.call("workspace/create", map[string]string{"path": dir}), &workspace)
	id := createLive(c, workspace.WorkspaceID, "pi", agent.Settings{Model: model, Effort: "low", PermissionMode: "manual"}, false)
	// The generated title arrives once, before the first turn's helper forgets
	// the messages about the session. Then the first prompt's turn ends.
	if title := labelIn(c, id); strings.TrimSpace(title) == "" {
		t.Errorf("Pi titled the session %q", title)
	}
	for c.update(id, "state").State != "idle" {
	}
	// turn sends text, answers each approval with response, and returns the
	// approvals' tools and the turn's updates once the session is idle.
	turn := func(text, response string) ([]string, []agent.Update) {
		t.Helper()
		c.forget(id)
		c.call("session/send", map[string]string{"session_id": id, "text": text})
		var asked []string
		var updates []agent.Update
		for {
			var u agent.Update
			c.next(func(m message) bool {
				if m.Method != "session/update" || m.sessionID() != id {
					return false
				}
				json.Unmarshal(m.Params, &u)
				return true
			})
			updates = append(updates, u)
			switch {
			case u.Type == "approval":
				var request struct {
					ToolName string `json:"tool_name"`
				}
				json.Unmarshal(u.Request, &request)
				asked = append(asked, request.ToolName)
				c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": json.RawMessage(response)})
			case u.Type == "exited":
				t.Fatalf("%q ended the session: %s", text, u.Error)
			case u.Type == "state" && u.State == "idle":
				return asked, updates
			}
		}
	}

	// In Manual, the shell command waits for the user, and runs once allowed.
	asked, _ := turn("Use the bash tool to run `touch allowed.txt`, then reply with just the word done.", `{"behavior":"allow"}`)
	if !slices.Contains(asked, "bash") {
		t.Fatalf("Haiku did not ask to run bash (%v); run again", asked)
	}
	if _, err := os.Stat(filepath.Join(dir, "allowed.txt")); err != nil {
		t.Errorf("the allowed command did not run: %v", err)
	}

	// A denied call tells Pi why, and the turn goes on to its result.
	asked, updates := turn("Use the bash tool to run `touch denied.txt`, then reply with just the word done.", `{"behavior":"deny","message":"not now"}`)
	if !slices.Contains(asked, "bash") {
		t.Fatalf("Haiku did not ask to run bash (%v); run again", asked)
	}
	if _, err := os.Stat(filepath.Join(dir, "denied.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the denied command ran: %v", err)
	}
	told, ended := false, false
	for _, u := range updates {
		told = told || u.Type == "tool_result" && u.Result.IsError && u.Result.Text == "The user denied this tool call: not now"
		ended = ended || u.Type == "result" && !u.Result.IsError
	}
	if !told || !ended {
		t.Errorf("after the denial: told Pi %v, turn ended %v: %+v", told, ended, updates)
	}

	// Ox's tools run without asking, even in Manual.
	asked, updates = turn("Call the mcp__ox__list_models tool now, then reply with just ok.", `{"behavior":"deny","message":"no"}`)
	listed := false
	for _, u := range updates {
		if u.Type == "tool_use" && u.ToolName == "mcp__ox__list_models" {
			listed = true
		}
		if u.Type == "tool_result" && listed && (u.Result.IsError || !strings.Contains(u.Result.Text, model)) {
			t.Errorf("list_models returned %+v", u.Result)
		}
	}
	if !listed {
		t.Fatalf("Haiku did not call mcp__ox__list_models; run again: %+v", updates)
	}
	if len(asked) > 0 {
		t.Errorf("Ox's tool asked for approval: %v", asked)
	}

	// Stop drops a prompt Pi holds queued and ends the turn, and Pi never
	// takes it.
	const steer = "Then reply with the word steered."
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "Use the bash tool to run `sleep 30`, then reply with just the word done."})
	approval := c.update(id, "approval")
	c.call("session/approve", map[string]any{"session_id": id, "request_id": approval.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	var queued struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": steer}), &queued)
	for c.update(id, "prompt_queued").MessageID != queued.MessageID {
	}
	c.call("session/interrupt", map[string]string{"session_id": id})
	if u := c.update(id, "prompt_cancelled"); u.MessageID != queued.MessageID {
		t.Errorf("the interrupt dropped %+v", u)
	}
	if result := c.update(id, "result").Result; !result.IsError || result.Text != "Interrupted" {
		t.Errorf("the interrupted turn's result %+v", result)
	}
	for c.update(id, "state").State != "idle" {
	}
	turn("Reply with just the word ok.", `{"behavior":"deny","message":"no"}`)
	tokenOf := func() string {
		t.Helper()
		workspaces, err := st.Workspaces()
		if err != nil {
			t.Fatal(err)
		}
		for _, w := range workspaces {
			for _, record := range w.Sessions {
				if record.ID == id {
					return record.ResumeToken
				}
			}
		}
		t.Fatal("the session is not stored")
		return ""
	}
	// userTexts are the user messages in Pi's session file.
	userTexts := func(file string) []string {
		t.Helper()
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var texts []string
		for line := range strings.Lines(string(data)) {
			var entry struct {
				Message struct {
					Role    string `json:"role"`
					Content []struct {
						Text string `json:"text"`
					} `json:"content"`
				} `json:"message"`
			}
			json.Unmarshal([]byte(line), &entry)
			if entry.Message.Role == "user" {
				for _, block := range entry.Message.Content {
					texts = append(texts, block.Text)
				}
			}
		}
		return texts
	}
	if texts := userTexts(tokenOf()); slices.Contains(texts, steer) {
		t.Errorf("Pi took the dropped steer: %q", texts)
	}

	// A parked session resumes its conversation.
	c.update(id, "parked")
	token := tokenOf()
	if token == "" {
		t.Fatal("the session has no resume token")
	}
	if _, err := os.Stat(token); err != nil {
		t.Fatalf("the resume token is not Pi's session file: %v", err)
	}
	turn("Reply with just the word ok.", `{"behavior":"deny","message":"no"}`)
	if tokenOf() != token {
		t.Errorf("resuming changed the token from %q to %q", token, tokenOf())
	}

	// A parked session whose recorded directory is gone, such as a removed
	// worktree, continues its conversation in the run directory under a new
	// session file.
	c.update(id, "parked")
	gone := t.TempDir()
	os.Remove(gone)
	data, err := os.ReadFile(token)
	if err != nil {
		t.Fatal(err)
	}
	header, rest, _ := strings.Cut(string(data), "\n")
	var fields map[string]any
	if err := json.Unmarshal([]byte(header), &fields); err != nil {
		t.Fatal(err)
	}
	fields["cwd"] = gone
	moved, _ := json.Marshal(fields)
	if err := os.WriteFile(token, append(append(moved, '\n'), rest...), 0o644); err != nil {
		t.Fatal(err)
	}
	turn("Reply with just the word ok.", `{"behavior":"deny","message":"no"}`)
	if fork := tokenOf(); fork == token {
		t.Error("the session resumed the file recorded in the missing directory")
	} else if texts := userTexts(fork); len(texts) < 2 {
		t.Errorf("the fork does not hold the earlier conversation: %q", texts)
	}
	token = tokenOf()

	// A parked session whose conversation Pi no longer has says so and
	// returns the prompt.
	c.update(id, "parked")
	if err := os.Remove(token); err != nil {
		t.Fatal(err)
	}
	c.forget(id)
	var lost struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "Reply with just the word ok."}), &lost)
	if u := c.update(id, "prompt_cancelled"); u.MessageID != lost.MessageID {
		t.Errorf("the lost conversation kept the prompt: %+v", u)
	}
	if u := c.update(id, "exited"); !strings.Contains(u.Error, "could not resume the earlier conversation") {
		t.Errorf("the lost conversation ended with %q", u.Error)
	}
	c.update(id, "parked")
	if token := tokenOf(); token != "" {
		t.Errorf("the lost conversation's token was kept: %q", token)
	}
}
