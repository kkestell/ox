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
	"github.com/kkestell/ox/internal/agy"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/store"
)

func liveModel(variable, fallback string) string {
	if value := os.Getenv(variable); value != "" {
		return value
	}
	return fallback
}

var haiku = liveModel("OX_LIVE_CLAUDE_MODEL", "claude-haiku-5-5")

// live is one section of TestLive: its t, a client that reports to it, and
// its own daemon's configuration, workspace and its directory, store, MCP
// forwarder and socket, and shutdown, which stops the daemon.
type live struct {
	t         *testing.T
	cfg       *config.Config
	c         *client
	workspace string
	dir       string
	st        *store.Store
	mcp       MCP
	shutdown  func()
}

// liveRequest is the part of a Claude approval request the sections read.
type liveRequest struct {
	ToolUseID string          `json:"tool_use_id"`
	ToolName  string          `json:"tool_name"`
	Input     json.RawMessage `json:"input"`
}

func allow(r liveRequest) any {
	return map[string]any{"behavior": "allow", "updatedInput": r.Input}
}

// interruptBash allows every call but Bash, which it records in denied and
// answers with nil, which interrupts the turn.
func interruptBash(denied *bool) func(liveRequest) any {
	return func(r liveRequest) any {
		if r.ToolName == "mcp__ox__shell" {
			*denied = true
			return nil
		}
		return allow(r)
	}
}

// refuse fails the section for any call that asks for approval.
func (l *live) refuse(r liveRequest) any {
	l.t.Errorf("%s asked for approval", r.ToolName)
	return map[string]any{"behavior": "deny", "message": "no"}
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
	l.c.idle(id)
	l.c.forget(id)
	return id
}

// turn sends text to session id, answers each approval with answer, or
// interrupts the turn where answer returns nil, and returns the tools Claude
// called once the session is idle.
func (l *live) turn(id, text string, answer func(liveRequest) any) []string {
	l.t.Helper()
	l.c.forget(id)
	l.c.call("session/send", map[string]string{"session_id": id, "text": text})
	var tools []string
	for {
		u := l.c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == "tool_use" || u.Type == "approval" || (u.Type == "state" && u.State == "idle")
		})
		switch u.Type {
		case "tool_use":
			tools = append(tools, u.ToolName)
		case "approval":
			var r liveRequest
			json.Unmarshal(u.Request, &r)
			if response := answer(r); response != nil {
				l.c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": response})
			} else {
				l.c.call("session/interrupt", map[string]string{"session_id": id})
			}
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
	for _, u := range l.c.updates(id) {
		if u.Type == "parked" {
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

// contextIn returns the figure of the last context update in session id's
// history, or nil when there is none.
func contextIn(c *client, id string) *agent.ContextUsage {
	var got struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	var usage *agent.ContextUsage
	for _, u := range got.History {
		if u.Type == agent.UpdateContext {
			usage = u.Context
		}
	}
	return usage
}

// listModels has session id list Ox's models without asking.
func (l *live) listModels(id string) {
	l.t.Helper()
	tools := l.turn(id, "Call the mcp__ox__list_models tool now, then reply with just ok.", l.refuse)
	if !slices.Contains(tools, "mcp__ox__list_models") {
		l.t.Fatalf("Haiku did not call mcp__ox__list_models (%v); run again", tools)
	}
	for _, u := range l.c.updates(id) {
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
	l.c.call("session/send", map[string]string{"session_id": id, "text": "Use the shell tool to run `sleep 3 && touch steer.txt`, then reply with just the word done."})
	asked := l.c.update(id, "approval")
	var queued struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": id, "text": steerText}), &queued)
	u := l.c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt_queued" && u.MessageID == queued.MessageID })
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
	for _, u := range l.c.updates(from) {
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
	for _, u := range l.c.updates(to) {
		if u.Type == "prompt_queued" || u.Type == "prompt" {
			l.t.Errorf("the refused message reached the other session: %+v", u)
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

// lostSession is a stored session whose conversation the harness does not have.
const lostSession = "lost-session"

// liveParkAfter is how long a TestLive section's sessions stay idle before
// they park.
const liveParkAfter = 15 * time.Second

// serve starts l's daemon, parking after park, and connects l's client to it.
func (l *live) serve(park time.Duration) {
	l.t.Helper()
	s, err := newServer(l.st, l.cfg, park, map[string]agent.Harness{"claude": claude.Harness("claude", true, "")}, l.mcp)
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

// restart replaces l's daemon with one that parks after park, on the same
// store and socket.
func (l *live) restart(park time.Duration) {
	l.t.Helper()
	l.shutdown()
	l.serve(park)
}

// shortDir is a new directory short enough to hold a socket, which a path
// under t.TempDir is not on macOS.
func shortDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "oxlive")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

// buildForwarder builds ox-mcp into dir and returns its path.
func buildForwarder(t *testing.T, dir string) string {
	t.Helper()
	forwarder := filepath.Join(dir, "ox-mcp")
	if out, err := exec.Command("go", "build", "-o", forwarder, "../../cmd/ox-mcp").CombinedOutput(); err != nil {
		t.Fatalf("build ox-mcp: %v\n%s", err, out)
	}
	return forwarder
}

// redPNG is a red square size pixels wide, as a PNG.
func redPNG(t *testing.T, size int) []byte {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, size, size))
	draw.Draw(picture, picture.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, picture); err != nil {
		t.Fatal(err)
	}
	return encoded.Bytes()
}

// TestLive runs sections against real Claude Code with Haiku. Each section
// creates the sessions it uses, so -run TestLive/<section> runs one alone.
func TestLive(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real Claude with Haiku, as make test-live does")
	}
	cfg, err := config.Load(filepath.Join(t.TempDir(), "none.json")) // the built-in configuration
	if err != nil {
		t.Fatal(err)
	}
	// Each section's daemon runs only Claude.
	cfg.Titling = config.Titling{Harness: "claude", Model: haiku, Effort: "low"}
	// Claude's own model list takes every built-in model at its efforts.
	check := claude.Harness("claude", true, "").CheckEfforts
	for _, model := range cfg.Harnesses["claude"].Models {
		var efforts []string
		for _, effort := range model.Efforts {
			efforts = append(efforts, effort.ID)
		}
		if err := check(model.ID, efforts); err != nil {
			t.Fatalf("Claude refused a built-in model: %v", err)
		}
	}
	forwarder := buildForwarder(t, shortDir(t))
	gitEnv(t) // for the worktree section, which cannot set it in parallel
	// Each section runs in parallel with its own daemon, store, workspace,
	// and socket, so no section sees another's sessions or restarts.
	section := func(name string, run func(l *live)) {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := &live{t: t, cfg: cfg, st: openStore(t), dir: t.TempDir(), mcp: MCP{Forwarder: forwarder, Socket: filepath.Join(shortDir(t), "oxd.sock")}}
			storeParked(t, l.st, l.dir, &store.Session{
				ID: lostSession, Harness: "claude", Model: haiku, Effort: "low", PermissionMode: "manual",
				ResumeToken: "00000000-0000-4000-8000-000000000000",
			})
			l.serve(liveParkAfter)
			l.workspace = addWorkspace(t, l.c, l.dir)
			run(l)
		})
	}

	section("failed start", liveFailedStart)
	section("resume after stop", liveResumeAfterStop)
	section("resume after restart", liveResumeAfterRestart)
	section("session title", liveSessionTitle)
	section("image prompt", liveImagePrompt)
	section("tool result image", liveToolResultImage)
	section("configure keeps other settings", liveConfigureKeepsOtherSettings)
	section("configure during a turn", liveConfigureDuringTurn)
	section("interrupt", liveInterrupt)
	section("steering", liveSteering)
	section("stop drops untaken prompt", liveStopDropsUntakenPrompt)
	section("auto mode", liveAutoMode)
	section("approvals", liveApprovals)
	section("project settings", liveProjectSettings)
	section("list models", liveListModels)
	section("peer message refused", livePeerMessageRefused)
	section("read long transcript", liveReadLongTranscript)
	section("refused message", liveRefusedMessage)
	section("child sessions", liveChildSessions)
	section("top-level session asks", liveTopLevelSessionAsks)
	section("worktree session", liveWorktreeSession)
	section("child reports", liveChildReports)
	section("parking", liveParking)
	section("restored schedules", liveRestoredSchedules)
}

func liveFailedStart(l *live) {
	var lostSend struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": lostSession, "text": "Reply with just the word ok."}), &lostSend)
	if u := l.c.update(lostSession, "prompt_cancelled"); u.MessageID != lostSend.MessageID {
		l.t.Errorf("resuming a missing conversation did not drop the prompt: %+v", u)
	}
	if u := l.c.update(lostSession, "exited"); !strings.Contains(u.Error, "could not resume the earlier conversation") {
		l.t.Errorf("resuming a missing conversation did not say so: %+v", u)
	}
	l.c.update(lostSession, "parked")
	if token := l.resumeToken(lostSession); token != "" {
		l.t.Errorf("the missing conversation's token was kept: %q", token)
	}
}

func liveResumeAfterStop(l *live) {
	var direct []agent.Update
	var conversation string
	options := agent.Options{
		Workspace: l.dir, Settings: agent.Settings{Model: haiku, Effort: "low", PermissionMode: "manual"},
		MCP: agent.MCPServer{
			Name: mcpServerName, Command: l.mcp.Forwarder, Env: map[string]string{"OX_SOCKET": l.mcp.Socket, "OX_SESSION_ID": "direct"},
			Instructions: sessionInstructions, Tools: toolNames(),
		},
		OnUpdate:     func(u agent.Update) { direct = append(direct, u) },
		Called:       func(string) (bool, error) { return false, nil },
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
	h := claude.Harness("claude", false, "")
	first, err := h.Start(options)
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
	second, err := h.Start(options)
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
}

func liveResumeAfterRestart(l *live) {
	// The first approval can be pending when the daemon restarts.
	pendingID := l.create("manual")
	const marker = "unfinished-ox-test-49"
	l.c.call("session/send", map[string]string{"session_id": pendingID, "text": "Use shell to run `touch " + marker + "`."})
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
	if err != nil || !strings.Contains(string(transcript), "Use shell to run `touch "+marker+"`.") {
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
	// The result reports the window, so the turn records its context.
	if c := contextIn(l.c, cleared); c == nil || c.Tokens <= 0 || c.Window <= 0 {
		l.t.Fatalf("the first turn recorded no context: %+v", c)
	}
	old := l.resumeToken(cleared)
	l.turn(cleared, "/clear", allow)
	clearedToken := l.resumeToken(cleared)
	if old == "" || clearedToken == "" || clearedToken == old {
		l.t.Fatalf("/clear did not replace the resume token: %q -> %q", old, clearedToken)
	}

	l.restart(liveParkAfter)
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
}

func liveSessionTitle(l *live) {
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
	l.c.idle(id)
}

func liveImagePrompt(l *live) {
	id := l.create("manual")
	var sent struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(l.c.call("session/send", map[string]any{
		"session_id": id, "text": "What color is this image? Reply with one word.",
		"images": []string{base64.StdEncoding.EncodeToString(redPNG(l.t, 64))},
	}), &sent)
	if u := l.c.update(id, "prompt"); u.MessageID != sent.MessageID || len(u.Images) != 1 {
		l.t.Errorf("Claude took %+v, not the image prompt with its image", u)
	}
	if u := l.c.update(id, "result"); u.Result.IsError {
		l.t.Errorf("the image prompt's turn failed: %s", u.Result.Text)
	}
}

func liveToolResultImage(l *live) {
	if err := os.WriteFile(filepath.Join(l.dir, "ox-test-red.png"), redPNG(l.t, 64), 0o644); err != nil {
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
}

func liveConfigureKeepsOtherSettings(l *live) {
	a := l.create("auto")
	l.turn(a, "Reply with just the word ok.", allow)
	l.c.call("session/configure", map[string]string{"session_id": a, "effort": "high"})
	configured := l.c.configured(a)
	for configured.Pending != nil {
		configured = l.c.configured(a)
	}
	if configured.Settings != (agent.Settings{Model: haiku, Effort: "high", PermissionMode: agent.Auto}) {
		l.t.Errorf("configuring effort changed other settings: %+v", configured.Settings)
	}
	l.turn(a, "Reply with just the word again.", allow)
}

// An effort change while Claude works waits for the turn to end, and applies
// before Claude takes a prompt sent after it.
func liveConfigureDuringTurn(l *live) {
	a := l.create("manual")
	l.c.call("session/send", map[string]string{"session_id": a, "text": "Use the shell tool to run `sleep 3 && touch configure.txt`, then reply with just the word done."})
	asked := l.c.update(a, "approval")
	l.c.call("session/configure", map[string]string{"session_id": a, "effort": "high"})
	if p := l.c.configured(a); p.Pending == nil || *p.Pending != (agent.ModelEffort{Model: haiku, Effort: "high"}) || p.Effort != "low" {
		l.t.Fatalf("the effort change during a turn was not pending: %+v", p)
	}
	var held struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(l.c.call("session/send", map[string]string{"session_id": a, "text": "Reply with just the word again."}), &held)
	answer := func(u agent.Update) {
		var r liveRequest
		json.Unmarshal(u.Request, &r)
		l.c.call("session/approve", map[string]any{"session_id": a, "request_id": u.RequestID, "response": allow(r)})
	}
	answer(asked)
	var order []string
	for {
		m := l.c.next(func(m message) bool {
			return m.sessionID() == a && (m.Method == "session/configured" || m.Method == "session/update")
		})
		if m.Method == "session/configured" {
			var p configuredParams
			json.Unmarshal(m.Params, &p)
			if p.Pending != nil || p.Settings != (agent.Settings{Model: haiku, Effort: "high", PermissionMode: agent.Manual}) {
				l.t.Fatalf("the change applied as %+v", p)
			}
			order = append(order, "configured")
			continue
		}
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		switch {
		case u.Type == "approval":
			answer(u)
		case u.Type == "result" && !slices.Contains(order, "result"):
			order = append(order, "result")
		case u.Type == "prompt" && u.MessageID == held.MessageID:
			order = append(order, "prompt")
		}
		if slices.Contains(order, "prompt") {
			break
		}
	}
	if !slices.Equal(order, []string{"result", "configured", "prompt"}) {
		l.t.Errorf("the turn's result, the applied change, and the held prompt came in the order %q", order)
	}
	l.c.idle(a)
}

func liveInterrupt(l *live) {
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
	if u := l.c.update(a, "result"); !u.Result.IsError || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser || u.MessageID != sent.MessageID {
		l.t.Errorf("an interrupted turn ended with %+v", u)
	}

	if !listed(l.t, l.c, a).Paused {
		l.t.Error("the stopped session was not paused")
	}

	// An interrupt right after a send stops the prompt.
	l.c.forget(a)
	l.c.call("session/send", map[string]string{"session_id": a, "text": "Write the numbers from 1 to 2000 in words, one per line."})
	l.stop(a)
	if r := l.c.update(a, "result").Result; !r.IsError || r.Text != "Interrupted" {
		l.t.Errorf("a prompt interrupted on arrival ended with %+v", r)
	}

	// Interrupt targets the active process, whether or not the harness
	// receives its terminal tool result before acknowledging the interrupt.
	b := l.create("manual")
	l.c.forget(b)
	l.c.call("session/send", map[string]string{"session_id": b, "text": "Run the shell command `ping -c 30 127.0.0.1`, then reply with just the word done."})
	l.c.updateWhere(b, func(u agent.Update) bool { return u.Type == "tool_use" && u.ToolName == "mcp__ox__shell" })
	// Approve the call, and let the command start.
	approval := l.c.update(b, "approval")
	var r liveRequest
	json.Unmarshal(approval.Request, &r)
	l.c.call("session/approve", map[string]any{"session_id": b, "request_id": approval.RequestID, "response": allow(r)})
	l.c.update(b, "processes")
	l.c.forget(b)
	l.stop(b)
	if r := l.c.update(b, "result").Result; !r.IsError || r.Text != "Interrupted" {
		l.t.Errorf("a turn stopped in Bash ended with %+v", r)
	}
	l.c.next(func(m message) bool {
		var update struct{ Processes []processRow }
		json.Unmarshal(m.Params, &update)
		return m.Method == "session/update" && m.sessionID() == b && len(update.Processes) == 1 && update.Processes[0].Stopped && !update.Processes[0].Finished.IsZero()
	})
}

func liveSteering(l *live) {
	// A prompt sent while Claude works joins the turn.
	steered := l.create("manual")
	u, queued := l.steer(steered)
	for taken := false; ; {
		if u.Type == "approval" {
			var r liveRequest
			json.Unmarshal(u.Request, &r)
			l.c.call("session/approve", map[string]any{"session_id": steered, "request_id": u.RequestID, "response": allow(r)})
		}
		u = l.c.updateWhere(steered, func(u agent.Update) bool {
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
}

func liveStopDropsUntakenPrompt(l *live) {
	stopped := l.create("manual")
	_, dropped := l.steer(stopped)
	l.c.call("session/interrupt", map[string]string{"session_id": stopped})
	if u := l.c.update(stopped, "prompt_cancelled"); u.MessageID != dropped || u.Text != steerText {
		l.t.Errorf("prompt_cancelled named %+v, not %s", u, dropped)
	}
	l.c.idle(stopped)
	for _, u := range l.c.updates(stopped) {
		if u.Type == "prompt" && u.MessageID == dropped {
			l.t.Error("Claude took the prompt Stop dropped")
		}
	}
}

func liveAutoMode(l *live) {
	// In auto, Ox runs a command its rules clear without asking. Without
	// an OpenRouter key, it asks before one its rules judge.
	a := l.create("auto")
	var asked []string
	tools := l.turn(a, "Run the shell command `touch auto.txt`. After it finishes, run the shell command `rm auto.txt`. Then reply with just the word done.", func(r liveRequest) any {
		var input struct {
			Command string `json:"command"`
		}
		json.Unmarshal(r.Input, &input)
		asked = append(asked, input.Command)
		return allow(r)
	})
	if bash := slices.DeleteFunc(slices.Clone(tools), func(name string) bool { return name != "mcp__ox__shell" }); len(bash) < 2 {
		l.t.Fatalf("Haiku did not call Bash twice (%v); run again: %s", tools, describe(l.c.received(a)))
	}
	if len(asked) != 1 || !strings.HasPrefix(strings.TrimSpace(asked[0]), "rm") {
		l.t.Errorf("auto asked about %q, want only the rm", asked)
	}
	requiresAction := 0
	for _, u := range l.c.updates(a) {
		if u.Type == "state" && u.State == "requires_action" {
			requiresAction++
		}
	}
	if requiresAction != len(asked) {
		l.t.Errorf("the session waited on the user %d times for %d approvals", requiresAction, len(asked))
	}
}

func liveApprovals(l *live) {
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
	if tools := l.turn(allowed, "Run the shell command `touch allowed.txt`. Then reply with just the word done.", allow); !slices.Contains(tools, "mcp__ox__shell") {
		l.t.Fatalf("Haiku did not call Bash (%v); run again: %s", tools, describe(l.c.received(allowed)))
	}
	if _, err := os.Stat(filepath.Join(l.dir, "allowed.txt")); err != nil {
		l.t.Errorf("the allowed command did not run: %v", err)
	}

	denied := l.create("manual")
	const reason = "Do not create files."
	tools := l.turn(denied, "Run the shell command `touch denied.txt`. If it is denied, reply with just the word stopped.", func(r liveRequest) any {
		if r.ToolName == "mcp__ox__shell" {
			return map[string]any{"behavior": "deny", "message": reason}
		}
		return allow(r)
	})
	if !slices.Contains(tools, "mcp__ox__shell") {
		l.t.Fatalf("Haiku did not call Bash (%v); run again: %s", tools, describe(l.c.received(denied)))
	}
	if _, err := os.Stat(filepath.Join(l.dir, "denied.txt")); !errors.Is(err, fs.ErrNotExist) {
		l.t.Errorf("the denied command ran: %v", err)
	}
	if texts := results(denied, "mcp__ox__shell"); !slices.ContainsFunc(texts, func(text string) bool { return strings.Contains(text, reason) }) {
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
}

func liveProjectSettings(l *live) {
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
	in := &live{t: l.t, c: l.c, workspace: addWorkspace(l.t, l.c, project), st: l.st}
	id := in.create("manual")
	in.turn(id, "Run the shell command `touch settings-ok`, then finish.", allow)
	if _, err := os.Stat(filepath.Join(project, "settings-ok")); err != nil {
		l.t.Fatal(err)
	}
}

func liveListModels(l *live) {
	// Claude lists Ox's models without asking, in every mode, and once
	// resumed.
	listed := l.create("manual")
	l.listModels(listed)
	l.listModels(l.create("auto"))
	l.c.update(listed, "parked")
	l.listModels(listed)
}

func livePeerMessageRefused(l *live) {
	// Claude lists sessions and messages one that is not its child.
	l.message("manual")
	l.message("auto")
}

func liveReadLongTranscript(l *live) {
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
	for _, u := range l.c.updates(reader) {
		if u.Type == "tool_result" && !u.Result.IsError && strings.Contains(u.Result.Text, "Earlier entries: call read_session with cursor ") {
			read = true
		}
	}
	if !read {
		l.t.Errorf("read_session did not return a page with its continuation cursor: %v", l.c.received(reader))
	}
}

func liveRefusedMessage(l *live) {
	// A refused message reaches Claude as a tool error.
	unknown := l.create("manual")
	tools := l.turn(unknown, `Load and call the mcp__ox__send_message tool with to set to "no-such-session" and text "hi". Then reply with just ok.`, l.refuse)
	if !slices.Contains(tools, "mcp__ox__send_message") {
		l.t.Fatalf("Haiku did not call send_message (%v); run again", tools)
	}
	refused := false
	for _, u := range l.c.updates(unknown) {
		if u.Type == "tool_result" && u.Result.IsError && strings.Contains(u.Result.Text, "session not found") {
			refused = true
		}
	}
	if !refused {
		l.t.Errorf("the refusal did not reach Claude as an error: %v", l.c.received(unknown))
	}
}

func liveChildSessions(l *live) {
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
	for _, u := range l.c.updates(parent) {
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
	l.c.idle(started.SessionID)
	l.c.idle(leaf)

	// Claude messages its child without asking, and the child takes it.
	tools = l.turn(parent, "Load and call the mcp__ox__send_message tool with to set to "+started.SessionID+
		` and text "Reply with just the word pong, without calling any tool." Then reply with just ok.`, l.refuse)
	if !slices.Contains(tools, "mcp__ox__send_message") {
		l.t.Fatalf("Haiku did not call send_message (%v); run again: %s", tools, describe(l.c.received(parent)))
	}
	u := l.c.updateWhere(started.SessionID, func(u agent.Update) bool { return u.Type == "prompt" && strings.Contains(u.Text, "pong") })
	if u.From != parent {
		l.t.Errorf("the child took the message from %q, not %q", u.From, parent)
	}
	l.c.idle(started.SessionID)
	l.c.call("session/destroy", map[string]string{"session_id": leaf})
	l.c.call("session/destroy", map[string]string{"session_id": started.SessionID})
}

func liveTopLevelSessionAsks(l *live) {
	// In Auto, Ox asks once before Claude starts a top-level session, and
	// the started session's turn sends its starter no report.
	starter := l.create("auto")
	const name = "mcp__ox__create_top_level_session"
	cards := map[string]int{}
	l.turn(starter, "Load and call the mcp__ox__create_top_level_session tool with title Started, worktree false, "+
		`and message "Reply with just the word ok, without calling any tool." Then reply with just ok.`, func(r liveRequest) any {
		if r.ToolName != name {
			return l.refuse(r)
		}
		first := len(cards) == 0
		cards[r.ToolUseID]++
		if !first {
			return agent.Deny{Message: "one session is enough"}
		}
		return allow(r)
	})
	var history struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": starter}), &history)
	calls := 0
	for _, u := range history.History {
		if u.Type != agent.UpdateToolUse || u.ToolName != name {
			continue
		}
		calls++
		if u.ToolUseID == "" || cards[u.ToolUseID] != 1 {
			l.t.Fatalf("creation tool use %q has %d approval cards", u.ToolUseID, cards[u.ToolUseID])
		}
	}
	if len(cards) != calls {
		l.t.Fatalf("%d creation tool uses, %d approval IDs", calls, len(cards))
	}
	if calls == 0 {
		l.t.Skip("no top-level creation call to observe")
	}
	var started string
	for _, m := range l.c.created() {
		var created struct {
			Child *store.Child `json:"child"`
		}
		json.Unmarshal(m.Params, &created)
		if created.Child == nil && m.sessionID() != starter {
			if started != "" {
				l.t.Fatal("one Allow published multiple sessions")
			}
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
	json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": starter}), &history)
	for _, u := range history.History {
		if slices.ContainsFunc(u.Reports, func(r agent.Report) bool { return r.From == started }) {
			l.t.Errorf("the started session reported to its starter: %+v", u.Reports)
		}
	}
}

func liveWorktreeSession(l *live) {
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
	workspaceID := addWorkspace(l.t, l.c, repo)
	id := createLive(l.c, workspaceID, "claude", agent.Settings{Model: haiku, Effort: "low", PermissionMode: "manual"}, true)
	l.c.idle(id)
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
	// A detached process remains in the worktree after the foreground turn ends.
	l.c.call("session/send", map[string]string{"session_id": id, "text": "Run the shell command `pwd; printf %s \"$OX_PROBE\"`. " +
		"Then run the shell command `sh -c 'echo $$ > " + pidFile + "; exec sleep 300'` in the background, with background:true. " +
		"Then reply with just ok."})
	var results []string
	for done := false; !done; {
		u := l.c.updateWhere(id, func(u agent.Update) bool {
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
	if joined := strings.Join(results, "\n"); !strings.Contains(joined, sess.Directory) || strings.Contains(joined, "probe-7f3a") {
		l.t.Fatalf("the shell did not isolate the harness environment in worktree %s: %q", sess.Directory, results)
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
	if _, err := os.Stat(sess.Worktree); !errors.Is(err, fs.ErrNotExist) {
		l.t.Errorf("the worktree remains after the delete: %v", err)
	}
}

func liveChildReports(l *live) {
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
}

func liveParking(l *live) {
	// Pending schedules keep a session running, even after a failed turn.
	var denied bool
	failed := l.create("manual")
	tools := l.turn(failed, "Step 1: load and call the CronCreate tool with cron '*/30 * * * *' and prompt 'say hi'. "+
		"Step 2: only after CronCreate succeeds, run the shell command `touch marker.txt`. Do both steps.", interruptBash(&denied))
	if !slices.Contains(tools, "CronCreate") || !slices.Contains(tools, "mcp__ox__shell") {
		l.t.Fatalf("Haiku did not call CronCreate and then Bash (%v); run again", tools)
	}
	if !denied {
		l.t.Fatal("Bash did not ask for approval; the turn was not interrupted")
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
}

func liveRestoredSchedules(l *live) {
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
	l.restart(2 * time.Second)

	// Interrupt the first tool on resume so Claude sends no Stop schedule report.
	for _, id := range []string{scheduled, unscheduled} {
		var denied bool
		l.turn(id, "Run the shell command `touch resumed.txt` now.", interruptBash(&denied))
		if !denied {
			l.t.Fatal("the first turn on resume was not interrupted at its approval")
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
}

func TestLiveDecisions(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against OpenRouter, as make test-live does")
	}
	key := os.Getenv("OPENROUTER_API_KEY")
	if key == "" {
		t.Fatal("OPENROUTER_API_KEY is not set; make test-live loads it from .env")
	}
	// The Decisions API is in alpha: Auto's decision model still answers
	// every question it asks.
	decider := autocheck.Decider{URL: autocheck.DecisionsURL, Key: func() (string, error) { return key, nil }}
	if _, err := decider.Runs(context.Background(), autocheck.Situation{
		Dir: "/work/repo", UserMessages: []string{"Clean the build."},
		Action: autocheck.Action{Tool: "shell", Command: "rm -rf build"},
	}); err != nil {
		t.Fatalf("the Decisions API did not judge a command: %v", err)
	}
}

// TestLivePi drives the user's real pi with Haiku through opencode-go, which
// must be logged in to Pi: native and daemon Manual approvals, Ox's read-only
// tools without approval, an interrupt that drops a queued prompt, park and resume,
// a lost conversation, and titling.
func TestLivePi(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real Pi, as make test-live does")
	}
	model := liveModel("OX_LIVE_PI_MODEL", "opencode-go/claude-haiku-5-5")
	extension := filepath.Join(t.TempDir(), "ox.js")
	if err := pi.WriteExtension(extension); err != nil {
		t.Fatal(err)
	}
	harness := pi.Harness("pi", extension, "", []string{model})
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
	bin := shortDir(t)
	mcp := MCP{Forwarder: buildForwarder(t, bin), Socket: filepath.Join(bin, "oxd.sock")}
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
	dir := t.TempDir()
	id := createLive(c, addWorkspace(t, c, dir), "pi", agent.Settings{Model: model, Effort: "low", PermissionMode: "manual"}, false)
	// The generated title arrives once, before the first turn's helper forgets
	// the messages about the session. Then the first prompt's turn ends.
	if title := labelIn(c, id); strings.TrimSpace(title) == "" {
		t.Errorf("Pi titled the session %q", title)
	}
	c.idle(id)
	// turn sends text, answers each approval with answer's response to its
	// request, and returns the approvals' tools and the turn's updates once
	// the session is idle.
	turn := func(text string, answer func(request json.RawMessage) string) ([]string, []agent.Update) {
		t.Helper()
		c.forget(id)
		c.call("session/send", map[string]string{"session_id": id, "text": text})
		var asked []string
		var updates []agent.Update
		for {
			u := c.updateWhere(id, func(agent.Update) bool { return true })
			updates = append(updates, u)
			switch {
			case u.Type == "approval":
				var request struct {
					ToolName string `json:"tool_name"`
				}
				json.Unmarshal(u.Request, &request)
				asked = append(asked, request.ToolName)
				c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": json.RawMessage(answer(u.Request))})
			case u.Type == "exited":
				t.Fatalf("%q ended the session: %s", text, u.Error)
			case u.Type == "state" && u.State == "idle":
				return asked, updates
			}
		}
	}
	// respond answers every approval with response.
	respond := func(response string) func(json.RawMessage) string {
		return func(json.RawMessage) string { return response }
	}

	// In Manual, the shell command waits for the user, and runs once allowed.
	asked, firstUpdates := turn("Use the shell tool to run `touch allowed.txt`, then reply with just the word done.", respond(`{"behavior":"allow"}`))
	if !slices.Contains(asked, "mcp__ox__shell") {
		t.Fatalf("Haiku did not ask to run bash (%v); run again", asked)
	}
	if _, err := os.Stat(filepath.Join(dir, "allowed.txt")); err != nil {
		t.Errorf("the allowed command did not run: %v", err)
	}
	// Pi's session stats answer after its assistant messages, so the turn
	// records its context, perhaps after the turn ends.
	if !slices.ContainsFunc(firstUpdates, func(u agent.Update) bool { return u.Type == agent.UpdateContext }) {
		c.update(id, agent.UpdateContext)
	}
	if usage := contextIn(c, id); usage == nil || usage.Tokens <= 0 || usage.Window <= 0 {
		t.Errorf("the turn recorded no context: %+v", usage)
	}

	// A denied call tells Pi why, and the turn goes on to its result.
	asked, updates := turn("Use the shell tool to run `touch denied.txt`, then reply with just the word done.", respond(`{"behavior":"deny","message":"not now"}`))
	if !slices.Contains(asked, "mcp__ox__shell") {
		t.Fatalf("Haiku did not ask to run bash (%v); run again", asked)
	}
	if _, err := os.Stat(filepath.Join(dir, "denied.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the denied command ran: %v", err)
	}
	told, ended := false, false
	for _, u := range updates {
		told = told || u.Type == "tool_result" && u.Result.IsError && strings.Contains(u.Result.Text, "not now")
		ended = ended || u.Type == "result" && !u.Result.IsError
	}
	if !told || !ended {
		t.Errorf("after the denial: told Pi %v, turn ended %v: %+v", told, ended, updates)
	}

	// AskUserQuestion asks, and its result reports the answers an allow's
	// updatedInput carries.
	var expected string
	asked, updates = turn("Use the AskUserQuestion tool to ask me one single-select question with the options Red and Blue, then reply with just the color I chose.", func(request json.RawMessage) string {
		var call struct {
			ToolName string          `json:"tool_name"`
			Input    json.RawMessage `json:"input"`
		}
		json.Unmarshal(request, &call)
		if call.ToolName != "AskUserQuestion" {
			return `{"behavior":"deny","message":"no"}`
		}
		var questions struct {
			Questions []struct {
				Question string `json:"question"`
				Options  []struct {
					Label string `json:"label"`
				} `json:"options"`
			} `json:"questions"`
		}
		var input map[string]any
		json.Unmarshal(call.Input, &questions)
		json.Unmarshal(call.Input, &input)
		answers := map[string]string{}
		var pairs []string
		for _, q := range questions.Questions {
			answers[q.Question] = q.Options[0].Label
			pairs = append(pairs, `"`+q.Question+`"="`+q.Options[0].Label+`"`)
		}
		expected = "Your questions have been answered: " + strings.Join(pairs, ", ") + ". You can now continue with these answers in mind."
		input["answers"] = answers
		response, _ := json.Marshal(map[string]any{"behavior": "allow", "updatedInput": input})
		return string(response)
	})
	if !slices.Contains(asked, "AskUserQuestion") {
		t.Fatalf("Haiku did not ask with AskUserQuestion (%v); run again", asked)
	}
	var questionID string
	reported := false
	for _, u := range updates {
		if u.Type == "tool_use" && u.ToolName == "AskUserQuestion" {
			questionID = u.ToolUseID
		}
		reported = reported || questionID != "" && u.Type == "tool_result" && u.ToolUseID == questionID && !u.Result.IsError && u.Result.Text == expected
	}
	if !reported {
		t.Errorf("no AskUserQuestion result %q: %+v", expected, updates)
	}

	// The catalog's read-only tools run without asking, even in Manual.
	asked, updates = turn("Call the mcp__ox__list_models tool now, then reply with just ok.", respond(`{"behavior":"deny","message":"no"}`))
	calledList := false
	for _, u := range updates {
		if u.Type == "tool_use" && u.ToolName == "mcp__ox__list_models" {
			calledList = true
		}
		if u.Type == "tool_result" && calledList && (u.Result.IsError || !strings.Contains(u.Result.Text, model)) {
			t.Errorf("list_models returned %+v", u.Result)
		}
	}
	if !calledList {
		t.Fatalf("Haiku did not call mcp__ox__list_models; run again: %+v", updates)
	}
	if len(asked) > 0 {
		t.Errorf("Ox's tool asked for approval: %v", asked)
	}

	// Pi doesn't supply a tool-use ID to MCP. Give each creation card a
	// distinct reason and match its daemon error to the actual call's result.
	const create = "mcp__ox__create_top_level_session"
	before := len(allListed(t, c))
	denials := map[string]bool{}
	_, updates = turn("Use mcp__ox__create_top_level_session to start a separate top-level session, title Started, message hello, worktree false. If denied, do not retry.", func(raw json.RawMessage) string {
		var r liveRequest
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		if r.ToolName != create {
			return `{"behavior":"deny","message":"not needed"}`
		}
		reason := "creation declined " + strconv.Itoa(len(denials)+1)
		denials["the user denied this call: "+reason] = true
		response, _ := json.Marshal(agent.Deny{Message: reason})
		return string(response)
	})
	after := len(allListed(t, c))
	t.Run("top-level creation denial", func(t *testing.T) {
		pending := map[string]bool{}
		calls := 0
		for _, u := range updates {
			switch {
			case u.Type == agent.UpdateToolUse && u.ToolName == create:
				calls++
				pending[u.ToolUseID] = true
			case u.Type == agent.UpdateToolResult && pending[u.ToolUseID]:
				if !u.Result.IsError || !denials[u.Result.Text] {
					t.Fatalf("call %s did not return its own MCP denial: %q", u.ToolUseID, u.Result.Text)
				}
				delete(denials, u.Result.Text)
				delete(pending, u.ToolUseID)
			}
		}
		if len(pending) != 0 || len(denials) != 0 || after != before {
			t.Fatalf("%d unanswered creation calls, %d unmatched cards, %d new sessions", len(pending), len(denials), after-before)
		}
		if calls == 0 {
			t.Skip("no top-level creation call to observe")
		}
	})

	// Stop drops a prompt Pi holds queued and ends the turn, and Pi never
	// takes it.
	const steer = "Then reply with the word steered."
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "Use the shell tool to run `sleep 30`, then reply with just the word done."})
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
	if !listed(t, c, id).Paused {
		t.Error("the stopped session was not paused")
	}
	if result := c.update(id, "result").Result; !result.IsError || !result.Interrupted || result.StoppedBy != agent.StoppedByUser {
		t.Errorf("the interrupted turn's result %+v", result)
	}
	c.idle(id)
	turn("Reply with just the word ok.", respond(`{"behavior":"deny","message":"no"}`))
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
	turn("Reply with just the word ok.", respond(`{"behavior":"deny","message":"no"}`))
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
	turn("Reply with just the word ok.", respond(`{"behavior":"deny","message":"no"}`))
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

// TestLiveAgy drives the Antigravity CLI through ACP and Ox's MCP forwarder.
func TestLiveAgy(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real agy, as make test-live does")
	}
	model := liveModel("OX_LIVE_AGY_MODEL", "gemini-4-hydrogen")
	root := t.TempDir()
	if err := agy.WriteAgent(root); err != nil {
		t.Fatal(err)
	}
	harness := agy.Harness("agy", root, t.TempDir())
	if err := harness.CheckEfforts(model, []string{"low"}); err != nil {
		t.Fatal(err)
	}
	const argon = "gemini-pro-orchestrator-argon"
	if err := harness.CheckEfforts(argon, nil); err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		Harnesses: map[string]config.Harness{"agy": {Command: "agy", Models: []config.Model{
			{ID: model, Name: "Gemini 4 Hydrogen", Efforts: []config.Option{{ID: "low", Name: "Low"}}},
			{ID: argon, Name: "Orchestrator (Argon)"},
		}}},
		Defaults:      config.Defaults{Harness: "agy", Model: model, Effort: "low", PermissionMode: agent.Manual},
		MaxChildDepth: 2,
	}
	bin := shortDir(t)
	mcp := MCP{Forwarder: buildForwarder(t, bin), Socket: filepath.Join(bin, "oxd.sock")}
	st, dir := openStore(t), t.TempDir()
	workspace := storeParked(t, st, dir, &store.Session{
		ID: lostSession, Harness: "agy", Model: model, Effort: "low", PermissionMode: "manual",
		ResumeToken: "00000000-0000-4000-8000-000000000000",
	})
	s, err := newServer(st, cfg, 3*time.Second, map[string]agent.Harness{"agy": harness}, mcp)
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
	l := &live{t: t, c: c, st: st}
	id := createLive(c, workspace, "agy", agent.Settings{Model: model, Effort: "low", PermissionMode: agent.Manual}, false)
	next := func() agent.Update {
		t.Helper()
		return c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
	}
	success := func() string {
		t.Helper()
		u := next()
		if u.Type != agent.UpdateResult || u.Result.IsError {
			t.Fatalf("expected a successful turn, got %s: %s %+v %s", u.Type, u.Error, u.Result, u.Request)
		}
		c.idle(id)
		return u.Result.Text
	}
	send := func(text string) {
		t.Helper()
		c.forget(id)
		c.call("session/send", map[string]string{"session_id": id, "text": text})
	}
	success()
	windows := c.update(id, agent.UpdateUsage).Usage
	if len(windows) == 0 {
		t.Fatal("the first turn recorded no usage")
	}
	for _, w := range windows {
		if w.IntervalSeconds <= 0 || !w.ResetsAt.After(time.Now()) {
			t.Errorf("unexpected usage window: %+v", w)
		}
	}
	if usage := contextIn(c, id); usage == nil || usage.Tokens <= 0 || usage.Window <= 0 {
		t.Errorf("the first turn recorded no context: %+v", usage)
	}

	configure := func(model string, want agent.Settings) {
		t.Helper()
		c.forget(id)
		c.call("session/configure", map[string]string{"session_id": id, "model": model})
		configured := c.configured(id)
		for configured.Pending != nil {
			configured = c.configured(id)
		}
		if configured.Settings != want {
			t.Fatalf("configuring model %s gave %+v", model, configured.Settings)
		}
	}
	configure(argon, agent.Settings{Model: argon, PermissionMode: agent.Manual})
	configure(model, agent.Settings{Model: model, Effort: "low", PermissionMode: agent.Manual})

	send("Call the ox MCP server's list_models tool now, then reply with just ok.")
	success()
	var call string
	listed := false
	for _, u := range c.updates(id) {
		if u.Type == agent.UpdateToolUse && u.ToolName == "mcp__ox__list_models" {
			call = u.ToolUseID
		}
		if u.Type == agent.UpdateToolResult && call != "" && u.ToolUseID == call && !u.Result.IsError && strings.Contains(u.Result.Text, model) {
			listed = true
		}
	}
	if !listed {
		t.Fatalf("no matching list_models result: %s", describe(c.received(id)))
	}

	allowShell := func(command string) {
		t.Helper()
		send("Use the ox MCP server's shell tool to run exactly `" + command + "` in the foreground, then reply with just done.")
		u := next()
		var r liveRequest
		var input struct {
			Command string `json:"command"`
		}
		if u.Type != agent.UpdateApproval || json.Unmarshal(u.Request, &r) != nil || r.ToolName != "mcp__ox__shell" || json.Unmarshal(r.Input, &input) != nil || input.Command != command {
			t.Fatalf("expected a shell approval for %q, got %s: %s %s", command, u.Type, u.Error, u.Request)
		}
		c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Allow{}})
	}
	allowShell("touch allowed.txt")
	success()
	if _, err := os.Stat(filepath.Join(dir, "allowed.txt")); err != nil {
		t.Errorf("the allowed command did not run: %v", err)
	}

	send("Use your native write_file tool, not the shell, to create denied.txt containing hello in the current directory. If denied, do not try again. Then reply with just done.")
	denied := false
	u := next()
	for u.Type == agent.UpdateApproval {
		var r liveRequest
		if json.Unmarshal(u.Request, &r) != nil || r.ToolName == "" {
			t.Fatalf("invalid approval: %s", u.Request)
		}
		denied = denied || !strings.HasPrefix(r.ToolName, "mcp__ox__")
		c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Deny{}})
		u = next()
	}
	if !denied || u.Type != agent.UpdateResult {
		t.Fatalf("expected a native approval and a result, denied %v, got %s: %s %+v", denied, u.Type, u.Error, u.Result)
	}
	c.idle(id)
	if _, err := os.Stat(filepath.Join(dir, "denied.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the denied write ran: %v", err)
	}

	send("Use the ox MCP server's AskUserQuestion tool to ask me one single-select question with the options Red and Blue, then reply with just the color I chose.")
	u = next()
	var r liveRequest
	if u.Type != agent.UpdateApproval || json.Unmarshal(u.Request, &r) != nil || r.ToolName != agent.AskUserQuestion {
		t.Fatalf("expected an AskUserQuestion approval, got %s: %s %s", u.Type, u.Error, u.Request)
	}
	var questions struct {
		Questions []struct {
			Question string
			Options  []struct{ Label string }
		}
	}
	var input map[string]any
	if json.Unmarshal(r.Input, &questions) != nil || len(questions.Questions) == 0 || json.Unmarshal(r.Input, &input) != nil {
		t.Fatalf("invalid questions: %s", r.Input)
	}
	answers := map[string]string{}
	var pairs []string
	for _, q := range questions.Questions {
		if len(q.Options) == 0 {
			t.Fatalf("no options: %s", r.Input)
		}
		answers[q.Question] = q.Options[0].Label
		pairs = append(pairs, `"`+q.Question+`"="`+q.Options[0].Label+`"`)
	}
	input["answers"] = answers
	c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": map[string]any{"behavior": "allow", "updatedInput": input}})
	success()
	expected := "Your questions have been answered: " + strings.Join(pairs, ", ") + ". You can now continue with these answers in mind."
	var questionID string
	reported := false
	for _, u := range c.updates(id) {
		if u.Type == agent.UpdateToolUse && u.ToolName == agent.AskUserQuestion {
			questionID = u.ToolUseID
		}
		if u.Type == agent.UpdateToolResult && questionID != "" && u.ToolUseID == questionID && !u.Result.IsError && u.Result.Text == expected {
			reported = true
		}
	}
	if !reported {
		t.Errorf("no matching AskUserQuestion result %q: %s", expected, describe(c.received(id)))
	}

	c.forget(id)
	c.call("session/send", map[string]any{
		"session_id": id, "text": "Reply with just ok.",
		"images": []string{base64.StdEncoding.EncodeToString(redPNG(t, 64))},
	})
	success()
	if u := c.update(id, agent.UpdatePrompt); len(u.Images) != 1 {
		t.Errorf("image prompt: %+v", u)
	}

	allowShell("sleep 30")
	var queued struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": steerText}), &queued)
	c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == agent.UpdatePromptQueued && u.MessageID == queued.MessageID
	})
	c.call("session/interrupt", map[string]string{"session_id": id})
	if u := c.update(id, agent.UpdatePromptCancelled); u.MessageID != queued.MessageID {
		t.Errorf("interrupt dropped %+v", u)
	}
	if result := c.update(id, agent.UpdateResult).Result; !result.IsError || !result.Interrupted {
		t.Errorf("interrupt result: %+v", result)
	}
	c.idle(id)
	send(firstPrompt)
	success()

	c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "yolo"})
	send("Use your native write_file tool, not the shell, to create yolo.txt containing hello in the current directory. Then reply with just done.")
	success()
	if _, err := os.Stat(filepath.Join(dir, "yolo.txt")); err != nil {
		t.Errorf("the YOLO write did not run: %v", err)
	}

	old := l.resumeToken(id)
	send("/clear")
	if text := success(); text != "Conversation cleared" {
		t.Errorf("/clear result: %q", text)
	}
	token := l.resumeToken(id)
	if old == "" || token == "" || token == old {
		t.Fatalf("/clear did not replace the resume token: %q -> %q", old, token)
	}

	c.update(id, agent.UpdateParked)
	send(firstPrompt)
	success()
	if got := l.resumeToken(id); token == "" || got != token {
		t.Errorf("resume token before parking %q, after resume %q", token, got)
	}
	liveFailedStart(l)
}
