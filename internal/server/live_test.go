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

const liveShell = "mcp__ox__shell"

func readLiveRequest(t *testing.T, u agent.Update) liveRequest {
	t.Helper()
	var r liveRequest
	if err := json.Unmarshal(u.Request, &r); err != nil || r.ToolName == "" || u.RequestID == "" {
		t.Fatalf("invalid approval: %+v (%v)", u, err)
	}
	return r
}

func normalLiveResult(t *testing.T, u agent.Update) {
	t.Helper()
	if u.Type != agent.UpdateResult || u.Result == nil || u.Result.IsError || u.Result.Interrupted || u.Result.StoppedBy != "" {
		t.Fatalf("expected a normal turn result, got %s: %+v %s", u.Type, u.Result, u.Error)
	}
}

// A normal result without the requested call is inconclusive. A matching call
// without an approval, an abnormal result, and a missing event are failures.
// Other approvals are denied so a different tool choice can finish normally.
func holdLiveShell(t *testing.T, c *client, id, command string) (agent.Update, bool) {
	t.Helper()
	matches := func(name string, input json.RawMessage) bool {
		return name == liveShell && (command == "" || shellCommand(input) == command)
	}
	for {
		u := c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
		if u.Type == agent.UpdateApproval {
			r := readLiveRequest(t, u)
			if matches(r.ToolName, r.Input) {
				return u, true
			}
			c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": agent.Deny{Message: "not needed for this check"}})
			continue
		}
		normalLiveResult(t, u)
		for _, call := range c.updates(id) {
			if call.Type == agent.UpdateToolUse && matches(call.ToolName, call.Input) {
				t.Fatalf("shell %q ended without its approval: %+v", command, call)
			}
		}
		c.idle(id)
		return agent.Update{}, false
	}
}

func skipNoCall(t *testing.T, call string) {
	t.Helper()
	if t.Failed() {
		t.FailNow()
	}
	t.Skipf("INCONCLUSIVE: the model completed normally without calling %s", call)
}

func shellCommand(input json.RawMessage) string {
	var args struct{ Command string }
	json.Unmarshal(input, &args)
	return strings.TrimSpace(args.Command)
}

// liveToolResults checks each selected call against its own result. Selection
// is independent of whether an approval or result was emitted.
func liveToolResults(t *testing.T, updates []agent.Update, selectCall func(agent.Update) bool, check func(agent.Update, agent.Update)) int {
	t.Helper()
	calls := 0
	for _, call := range updates {
		if call.Type != agent.UpdateToolUse || !selectCall(call) {
			continue
		}
		calls++
		i := slices.IndexFunc(updates, func(u agent.Update) bool {
			return u.Type == agent.UpdateToolResult && u.ToolUseID == call.ToolUseID
		})
		if call.ToolUseID == "" || i < 0 || updates[i].Result == nil {
			t.Fatalf("%s call %q had no matching result: %s", call.ToolName, call.ToolUseID, call.Input)
		}
		check(call, updates[i])
	}
	return calls
}

func liveTool(name string) func(agent.Update) bool {
	return func(u agent.Update) bool { return u.ToolName == name }
}

func liveShellCall(command string) func(agent.Update) bool {
	return func(u agent.Update) bool { return u.ToolName == liveShell && shellCommand(u.Input) == command }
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

// onlyDeny denies extras without treating an unrelated tool choice as a
// permission failure. The named tools shouldn't have asked in this scenario.
func (l *live) onlyDeny(unexpected ...string) func(liveRequest) any {
	return func(r liveRequest) any {
		if slices.Contains(unexpected, r.ToolName) {
			l.t.Errorf("%s asked for approval", r.ToolName)
		}
		return agent.Deny{Message: "not needed for this check"}
	}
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
	for {
		u := l.c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == agent.UpdateResult || u.Type == agent.UpdateExited || u.Type == agent.UpdateApproval
		})
		if u.Type != agent.UpdateApproval {
			normalLiveResult(l.t, u)
			break
		}
		l.c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": l.onlyDeny()(readLiveRequest(l.t, u))})
	}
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
	sent := sendUserPrompt(l.t, l.c, id, text)
	var interrupted bool
	for {
		// Each scan sees the retained updates in order. A report can finish
		// before our prompt is taken, or be taken during its turn, in which
		// case the report's message ID tags the rest of that turn.
		var turn string
		var result agent.Update
		var tools []string
		u := l.c.updateWhere(id, func(u agent.Update) bool {
			switch u.Type {
			case agent.UpdateApproval, agent.UpdateExited:
				return true
			case agent.UpdatePromptCancelled:
				return u.MessageID == sent
			case agent.UpdatePrompt:
				if u.MessageID == sent || turn != "" && result.Type == "" {
					turn = u.MessageID
				}
			case agent.UpdateToolUse:
				tools = append(tools, u.ToolName)
			case agent.UpdateResult:
				if turn != "" && u.MessageID == turn && result.Type == "" {
					result = u
				}
			case agent.UpdateState:
				return turn != "" && u.State == agent.StateIdle
			}
			return false
		})
		switch u.Type {
		case agent.UpdateApproval:
			if response := answer(readLiveRequest(l.t, u)); response != nil {
				l.c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": response})
			} else {
				interrupted = true
				l.c.call("session/interrupt", map[string]string{"session_id": id})
			}
		case agent.UpdateExited:
			l.t.Fatalf("turn exited: %s", u.Error)
		case agent.UpdatePromptCancelled:
			l.t.Fatalf("prompt cancelled: %s", u.Error)
		default:
			if interrupted {
				if result.Result == nil || !result.Result.Interrupted || result.Result.StoppedBy != agent.StoppedByUser {
					l.t.Fatalf("Stop did not end the turn: %+v", result)
				}
			} else {
				normalLiveResult(l.t, result)
			}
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
func (l *live) listModels(id, scenario string) {
	l.t.Helper()
	l.turn(id, "Call the mcp__ox__list_models tool now, then reply with just ok.", l.onlyDeny("mcp__ox__list_models"))
	l.t.Run(scenario, func(t *testing.T) { checkLiveCatalog(t, l.c.updates(id), haiku) })
}

func checkLiveCatalog(t *testing.T, updates []agent.Update, model string) {
	t.Helper()
	const name = "mcp__ox__list_models"
	if liveToolResults(t, updates, liveTool(name), func(_ agent.Update, result agent.Update) {
		if result.Result.IsError || !strings.Contains(result.Result.Text, model) {
			t.Errorf("list_models returned no catalog: %+v", result.Result)
		}
	}) == 0 {
		skipNoCall(t, name)
	}
}

const steerText = "Also reply with the word steered."

// steer sends a prompt that waits on a Bash approval, then sends a second
// prompt while it waits, and returns the approval and the second prompt's ID.
func (l *live) steer(id string) (agent.Update, string) {
	l.t.Helper()
	l.c.forget(id)
	l.c.call("session/send", map[string]string{"session_id": id, "text": "Use Ox's shell tool to run `true`, then reply with just the word done."})
	asked, ok := holdLiveShell(l.t, l.c, id, "")
	if !ok {
		skipNoCall(l.t, liveShell)
	}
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
	l.turn(from, "Do both steps. Step 1: load and call the mcp__ox__list_sessions tool. "+
		"Step 2: load and call the mcp__ox__send_message tool with to set to "+to+
		` and text "Reply with just the word ok, without calling any tool." Then reply with just ok.`, l.onlyDeny("mcp__ox__list_sessions", "mcp__ox__send_message"))
	updates := l.c.updates(from)
	listed := liveToolResults(l.t, updates, liveTool("mcp__ox__list_sessions"), func(_, result agent.Update) {
		if result.Result.IsError || !strings.Contains(result.Result.Text, `"session_id":"`+to+`"`) {
			l.t.Errorf("list_sessions did not list the other session: %+v", result.Result)
		}
	})
	messaged := liveToolResults(l.t, updates, liveMessageTo(to), func(_, result agent.Update) {
		if !result.Result.IsError || !strings.Contains(result.Result.Text, "not a child of yours") {
			l.t.Errorf("the message to another top-level session was not refused: %+v", result.Result)
		}
	})
	for _, u := range l.c.updates(to) {
		if u.Type == "prompt_queued" || u.Type == "prompt" {
			l.t.Errorf("the refused message reached the other session: %+v", u)
		}
	}
	if listed == 0 {
		skipNoCall(l.t, "list_sessions")
	}
	if messaged == 0 {
		skipNoCall(l.t, "send_message")
	}
}

func liveMessageTo(id string) func(agent.Update) bool {
	return func(u agent.Update) bool {
		var input struct{ To string }
		return u.ToolName == "mcp__ox__send_message" && json.Unmarshal(u.Input, &input) == nil && input.To == id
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
	section("resume unfinished after restart", liveResumeUnfinished)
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
	for _, mode := range []string{"manual", "auto"} {
		section("peer message refused/"+mode, func(l *live) { l.message(mode) })
	}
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
		var result agent.Update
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
				case u.Type == agent.UpdateResult && u.MessageID == id:
					result = u
				case u.Type == agent.UpdateState && u.State == agent.StateIdle && u.MessageID == id:
					normalLiveResult(l.t, result)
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
	// Start the replacement immediately after Stop, without assuming the
	// previous OS process is still present (or already gone).
	first.Stop()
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
	select {
	case <-first.Reaped():
	case <-expiry(l.t):
		l.t.Fatal("the first harness was not reaped after Stop")
	}
}

func liveResumeUnfinished(l *live) {
	// The first approval can be pending when the daemon restarts.
	pendingID := l.create("manual")
	const marker = "unfinished-ox-test-49"
	l.c.call("session/send", map[string]string{"session_id": pendingID, "text": "Use shell to run `touch " + marker + "`."})
	if _, ok := holdLiveShell(l.t, l.c, pendingID, "touch "+marker); !ok {
		skipNoCall(l.t, "shell with the restart marker")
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

	l.restart(liveParkAfter)
	l.turn(pendingID, firstPrompt, allow)
	if l.resumeToken(pendingID) != pendingToken {
		l.t.Fatal("the reply did not resume the unfinished conversation")
	}
}

func liveResumeAfterRestart(l *live) {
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
	l.c.forget(cleared)
	sent := sendUserPrompt(l.t, l.c, cleared, "/clear")
	// Claude's local command can go idle without a visible result. Its
	// changed resume token below is the completion evidence.
	u := l.c.updateWhere(cleared, func(u agent.Update) bool {
		return u.Type == agent.UpdateExited || u.Type == agent.UpdateApproval || u.Type == agent.UpdateState && u.State == agent.StateIdle
	})
	if u.Type != agent.UpdateState {
		l.t.Fatalf("/clear did not complete: %+v", u)
	}
	for _, u := range l.c.updates(cleared) {
		if u.Type == agent.UpdateResult && u.MessageID == sent {
			normalLiveResult(l.t, u)
		}
	}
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
	l.turn(cleared, firstPrompt, allow)
	if l.resumeToken(cleared) != clearedToken {
		l.t.Fatal("the cleared conversation did not resume")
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
	l.turn(id, "Use the Read tool to read ox-test-red.png, then reply with its color in one word.", allow)
	if liveToolResults(l.t, l.c.updates(id), func(u agent.Update) bool {
		return u.ToolName == "Read" && strings.Contains(string(u.Input), "ox-test-red.png")
	}, func(_, u agent.Update) {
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
	}) == 0 {
		skipNoCall(l.t, "Read on the fixture image")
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
	l.c.call("session/send", map[string]string{"session_id": a, "text": "Use Ox's shell tool to run `true`, then reply with just the word done."})
	asked, ok := holdLiveShell(l.t, l.c, a, "")
	if !ok {
		skipNoCall(l.t, liveShell)
	}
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
		case u.Type == agent.UpdateResult || u.Type == agent.UpdateExited:
			normalLiveResult(l.t, u)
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
	normalLiveResult(l.t, l.c.updateWhere(a, func(u agent.Update) bool {
		return u.Type == agent.UpdateExited || u.Type == agent.UpdateResult && u.MessageID == held.MessageID
	}))
}

func liveInterrupt(l *live) {
	id := l.create("manual")
	// Stop immediately after Send. Claude can cancel the untaken prompt or
	// take it first; in the latter case the turn must have a result.
	first := sendUserPrompt(l.t, l.c, id, firstPrompt)
	l.stop(id)
	u := l.c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == agent.UpdatePromptCancelled || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
	})
	if u.MessageID != first || u.Type == agent.UpdateExited {
		l.t.Fatalf("Stop on arrival: %+v", u)
	}
	if u.Type == agent.UpdateResult {
		checkLiveStopRace(l.t, l.c, id, u)
	}
	l.c.forget(id)
	sent := sendUserPrompt(l.t, l.c, id, "Use Ox's shell tool to run `true`, then reply with just done.")
	approval, ok := holdLiveShell(l.t, l.c, id, "")
	if !ok {
		skipNoCall(l.t, liveShell)
	}
	// An unanswered approval, not the estimated length of a model reply or
	// shell command, guarantees there is a turn to interrupt.
	l.stop(id)
	if u := l.c.update(id, agent.UpdateResult); u.MessageID != sent || !u.Result.IsError || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser {
		l.t.Errorf("an interrupted turn ended with %+v", u)
	}
	if u := l.c.update(id, agent.UpdateApprovalCancelled); u.RequestID != approval.RequestID {
		l.t.Errorf("Stop withdrew the wrong card: %+v", u)
	}
	if !listed(l.t, l.c, id).Paused {
		l.t.Error("the stopped session was not paused")
	}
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
			return u.Type == "prompt" || u.Type == "approval" || u.Type == agent.UpdateExited || (u.Type == "state" && u.State == "idle")
		})
		if u.Type == "prompt" {
			taken = taken || u.MessageID == queued
		}
		if u.Type == agent.UpdateExited {
			l.t.Fatal("steering turn exited:", u.Error)
		}
		if u.Type == "state" {
			normalLiveResult(l.t, l.c.update(steered, agent.UpdateResult))
			if !taken {
				l.t.Error("Claude did not take the prompt sent while it worked")
			}
			break
		}
	}
}

func liveStopDropsUntakenPrompt(l *live) {
	stopped := l.create("manual")
	approval, dropped := l.steer(stopped)
	l.c.call("session/interrupt", map[string]string{"session_id": stopped})
	if u := l.c.update(stopped, agent.UpdateApprovalCancelled); u.RequestID != approval.RequestID {
		l.t.Errorf("Stop withdrew the wrong approval: %+v", u)
	}
	if u := l.c.update(stopped, agent.UpdateResult); !u.Result.IsError || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser {
		l.t.Errorf("Stop did not interrupt the turn: %+v", u)
	}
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
	// Make removal independently executable even if the model skips touch.
	if err := os.WriteFile(filepath.Join(l.dir, "auto.txt"), nil, 0o600); err != nil {
		l.t.Fatal(err)
	}
	asked := map[string]int{}
	approvals := 0
	l.turn(a, "Run `touch auto.txt` and then `rm auto.txt` as separate Ox shell calls. Then reply with just the word done.", func(r liveRequest) any {
		approvals++
		if r.ToolName == liveShell {
			command := shellCommand(r.Input)
			if command == "touch auto.txt" {
				l.t.Error("Auto asked before touch")
			}
			if command == "rm auto.txt" {
				asked[r.ToolUseID]++
				// Do not execute rm; each observed call remains independent.
				return agent.Deny{Message: "leave the fixture"}
			}
		}
		return allow(r)
	})
	updates := l.c.updates(a)
	touched := liveToolResults(l.t, updates, liveShellCall("touch auto.txt"), func(_, result agent.Update) {
		if result.Result.IsError {
			l.t.Errorf("Auto did not run touch: %+v", result.Result)
		}
	})
	removed := liveToolResults(l.t, updates, liveShellCall("rm auto.txt"), func(call, result agent.Update) {
		if asked[call.ToolUseID] != 1 || !result.Result.IsError || !strings.Contains(result.Result.Text, "leave the fixture") {
			l.t.Errorf("Auto rm call %q: %d approval cards, result %+v", call.ToolUseID, asked[call.ToolUseID], result.Result)
		}
		delete(asked, call.ToolUseID)
	})
	if len(asked) != 0 {
		l.t.Errorf("Auto rm approvals without matching tool calls: %v", asked)
	}
	requiresAction := 0
	for _, u := range l.c.updates(a) {
		if u.Type == "state" && u.State == "requires_action" {
			requiresAction++
		}
	}
	if requiresAction != approvals {
		l.t.Errorf("the session waited on the user %d times for %d approvals", requiresAction, approvals)
	}
	if touched == 0 {
		skipNoCall(l.t, "shell with `touch auto.txt`")
	}
	if removed == 0 {
		skipNoCall(l.t, "shell with `rm auto.txt`")
	}
}

func liveApprovals(l *live) {
	for _, approved := range []bool{true, false} {
		name := "deny"
		if approved {
			name = "allow"
		}
		l.t.Run(name, func(t *testing.T) {
			checkLiveShellApproval(t, l.c, l.create("manual"), l.dir, name+".txt", approved)
		})
	}
	l.t.Run("question", func(t *testing.T) {
		checkLiveQuestion(t, l.c, l.create("manual"))
	})
}

func checkLiveShellApproval(t *testing.T, c *client, id, dir, file string, approved bool) {
	t.Helper()
	const reason = "Do not create this file."
	command := "touch " + file
	l := &live{t: t, c: c}
	cards := 0
	l.turn(id, "Use Ox's shell tool to run `"+command+"`. If denied, do not retry. Then finish briefly.", func(r liveRequest) any {
		if r.ToolName != liveShell || shellCommand(r.Input) != command {
			return agent.Deny{Message: "not needed for this check"}
		}
		cards++
		if approved {
			return allow(r)
		}
		return agent.Deny{Message: reason}
	})
	calls := liveToolResults(t, c.updates(id), liveShellCall(command), func(_, result agent.Update) {
		if result.Result.IsError == approved || !approved && !strings.Contains(result.Result.Text, reason) {
			t.Errorf("shell %q after allow=%t: %+v", command, approved, result.Result)
		}
	})
	if cards != calls {
		t.Errorf("%d %q calls, %d approval cards", calls, command, cards)
	}
	_, err := os.Stat(filepath.Join(dir, file))
	if approved && calls > 0 && err != nil || (!approved || calls == 0) && !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("shell %q after allow=%t, %d calls: stat returned %v", command, approved, calls, err)
	}
	if calls == 0 {
		skipNoCall(t, "shell with `"+command+"`")
	}
}

func checkLiveQuestion(t *testing.T, c *client, id string) {
	t.Helper()
	const name = agent.AskUserQuestion
	l := &live{t: t, c: c}
	var replies []string
	l.turn(id, "Use the AskUserQuestion tool to ask me one single-select question with the options Red and Blue, then reply with just the color I chose.", func(r liveRequest) any {
		if r.ToolName != name {
			return agent.Deny{Message: "not needed for this check"}
		}
		var questions struct {
			Questions []struct {
				Question string
				Options  []struct{ Label string }
			}
		}
		var input map[string]any
		if json.Unmarshal(r.Input, &questions) != nil || len(questions.Questions) == 0 || json.Unmarshal(r.Input, &input) != nil {
			t.Fatalf("invalid question approval: %s", r.Input)
		}
		answers := map[string]string{}
		var reply []string
		for _, q := range questions.Questions {
			if len(q.Options) == 0 {
				t.Fatalf("no options: %s", r.Input)
			}
			label := q.Options[0].Label
			answers[q.Question] = label
			reply = append(reply, `"`+q.Question+`"="`+label+`"`)
		}
		replies = append(replies, "Your questions have been answered: "+strings.Join(reply, ", ")+". You can now continue with these answers in mind.")
		input["answers"] = answers
		return map[string]any{"behavior": "allow", "updatedInput": input}
	})
	cards := len(replies)
	calls := liveToolResults(t, c.updates(id), liveTool(name), func(_, result agent.Update) {
		i := slices.Index(replies, result.Result.Text)
		if result.Result.IsError || i < 0 {
			t.Errorf("question result did not carry an approved reply: %+v", result.Result)
		} else {
			replies = slices.Delete(replies, i, i+1)
		}
	})
	if calls != cards {
		t.Errorf("%d question calls, %d approval cards", calls, cards)
	}
	if calls == 0 {
		skipNoCall(t, name)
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
	checkLiveShellApproval(l.t, l.c, id, project, "settings-ok", true)
}

func liveListModels(l *live) {
	// Claude lists Ox's models without asking, in every mode, and once
	// resumed.
	listed := l.create("manual")
	l.listModels(listed, "manual")
	l.listModels(l.create("auto"), "auto")
	l.c.update(listed, "parked")
	l.listModels(listed, "resumed")
}

func liveReadLongTranscript(l *live) {
	// Claude reads another session's long transcript without asking.
	const endMarker = "END-MARKER-7731"
	long := l.create("manual")
	l.turn(long, strings.Repeat("lorem ipsum dolor sit amet ", 1420)+"The marker is "+endMarker+". Reply with just ok.", l.onlyDeny())
	reader := l.create("auto")
	const name = "mcp__ox__read_session"
	l.turn(reader, "Load and call the mcp__ox__read_session tool with to set to "+long+
		". Then reply with just ok.", l.onlyDeny(name))
	if liveToolResults(l.t, l.c.updates(reader), func(u agent.Update) bool {
		var input struct{ To, Cursor string }
		return u.ToolName == name && json.Unmarshal(u.Input, &input) == nil && input.To == long && input.Cursor == ""
	}, func(_, result agent.Update) {
		if result.Result.IsError || !strings.Contains(result.Result.Text, "Earlier entries: call read_session with cursor ") {
			l.t.Errorf("read_session did not return a continuation cursor: %+v", result.Result)
		}
	}) == 0 {
		skipNoCall(l.t, "read_session for the start of the long transcript")
	}
}

func liveRefusedMessage(l *live) {
	// A refused message reaches Claude as a tool error.
	unknown := l.create("manual")
	const name = "mcp__ox__send_message"
	l.turn(unknown, `Load and call the mcp__ox__send_message tool with to set to "no-such-session" and text "hi". Then reply with just ok.`, l.onlyDeny(name))
	if liveToolResults(l.t, l.c.updates(unknown), liveMessageTo("no-such-session"), func(_, result agent.Update) {
		if !result.Result.IsError || !strings.Contains(result.Result.Text, "session not found") {
			l.t.Errorf("the refusal did not reach Claude as an error: %+v", result.Result)
		}
	}) == 0 {
		skipNoCall(l.t, "send_message to the unknown session")
	}
}

func liveChildSessions(l *live) {
	// Claude starts a child session without asking, and the child starts
	// one of its own on its parent's request.
	parent := l.create("manual")
	childDir, err := os.MkdirTemp(l.dir, "child-")
	if err != nil {
		l.t.Fatal(err)
	}
	l.turn(parent, "Load and call the mcp__ox__create_session tool with name helper, title Helper, dir "+childDir+
		`, and message "Load and call the mcp__ox__create_session tool with name leaf, title Leaf, and message 'Reply with just the word ok, without calling any tool.' Then reply with just ok." Then reply with just ok.`, l.onlyDeny("mcp__ox__create_session"))
	started := liveCreatedChild(l, parent)
	child := started.SessionID
	if child == "" {
		skipNoCall(l.t, "create_session")
	}
	if u := l.c.update(child, "prompt"); u.From != parent {
		l.t.Errorf("the child took a prompt from %q, not %q", u.From, parent)
	}
	normalLiveResult(l.t, l.c.updateWhere(child, func(u agent.Update) bool {
		return u.Type == agent.UpdateResult || u.Type == agent.UpdateExited || u.Type == agent.UpdateApproval
	}))
	leaf := liveCreatedChild(l, child).SessionID
	l.c.idle(child)
	if leaf != "" {
		normalLiveResult(l.t, l.c.update(leaf, agent.UpdateResult))
		l.c.idle(leaf)
	}

	// The child can receive a message whether or not it started a child.
	l.turn(parent, "Load and call the mcp__ox__send_message tool with to set to "+child+
		` and text "Reply with just the word pong, without calling any tool." Then reply with just ok.`, l.onlyDeny("mcp__ox__send_message"))
	calls := liveToolResults(l.t, l.c.updates(parent), liveMessageTo(child), func(call, result agent.Update) {
		var input struct{ Text string }
		json.Unmarshal(call.Input, &input)
		if result.Result.IsError {
			l.t.Fatalf("send_message failed: %+v", result.Result)
		}
		u := l.c.updateWhere(child, func(u agent.Update) bool { return u.Type == agent.UpdatePrompt && u.From == parent })
		if u.Text != input.Text || u.MessageID == "" || result.Result.Text != "Accepted "+u.MessageID+" for "+child+"." {
			l.t.Fatalf("send_message receipt %q, child took %+v", result.Result.Text, u)
		}
	})
	if calls > 0 {
		l.c.idle(child)
	}
	if leaf != "" {
		l.c.call("session/destroy", map[string]string{"session_id": leaf})
	}
	l.c.call("session/destroy", map[string]string{"session_id": child})
	if started.Directory != childDir {
		skipNoCall(l.t, "create_session with the requested directory")
	}
	if leaf == "" {
		skipNoCall(l.t, "create_session from the child")
	}
	if calls == 0 {
		skipNoCall(l.t, "send_message to the child")
	}
}

// A publication and the result of the call that created it must agree.
func liveCreatedChild(l *live, parent string) created {
	l.t.Helper()
	var child created
	liveToolResults(l.t, l.c.updates(parent), liveTool("mcp__ox__create_session"), func(call, result agent.Update) {
		var input struct{ Name, Dir string }
		var started created
		if json.Unmarshal(call.Input, &input) != nil || result.Result.IsError || json.Unmarshal([]byte(result.Result.Text), &started) != nil || started.SessionID == "" {
			l.t.Fatalf("create_session %s: %+v", call.Input, result.Result)
		}
		var event struct {
			Directory string
			Child     *store.Child
		}
		for _, m := range l.c.received(started.SessionID) {
			if m.Method == "session/created" {
				json.Unmarshal(m.Params, &event)
			}
		}
		if event.Child == nil || event.Child.ParentID != parent || event.Child.Name != input.Name || event.Directory != started.Directory || filepath.IsAbs(input.Dir) && event.Directory != input.Dir {
			l.t.Fatalf("create_session %s returned %+v, published %+v", call.Input, started, event)
		}
		child = started
	})
	return child
}

func liveTopLevelSessionAsks(l *live) {
	// In Auto, Ox asks once before Claude starts a top-level session, and
	// the started session's turn sends its starter no report.
	starter := l.create("auto")
	const name = "mcp__ox__create_top_level_session"
	cards := map[string]int{}
	var allowed string
	l.turn(starter, "Load and call the mcp__ox__create_top_level_session tool with title Started, worktree false, "+
		`and message "Reply with just the word ok, without calling any tool." Then reply with just ok.`, func(r liveRequest) any {
		if r.ToolName != name {
			return agent.Deny{Message: "not needed for this check"}
		}
		cards[r.ToolUseID]++
		if allowed != "" {
			return agent.Deny{Message: "one session is enough"}
		}
		allowed = r.ToolUseID
		return allow(r)
	})
	var history struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(l.c.call("session/get", map[string]string{"session_id": starter}), &history)
	var published created
	calls := liveToolResults(l.t, history.History, liveTool(name), func(call, result agent.Update) {
		if cards[call.ToolUseID] != 1 {
			l.t.Fatalf("creation tool use %q has %d approval cards", call.ToolUseID, cards[call.ToolUseID])
		}
		if call.ToolUseID == allowed {
			if result.Result.IsError || json.Unmarshal([]byte(result.Result.Text), &published) != nil || published.SessionID == "" {
				l.t.Fatalf("allowed creation returned %+v", result.Result)
			}
		} else if !result.Result.IsError || !strings.Contains(result.Result.Text, "one session is enough") {
			l.t.Fatalf("denied creation returned %+v", result.Result)
		}
	})
	if len(cards) != calls {
		l.t.Fatalf("%d creation tool uses, %d approval IDs", calls, len(cards))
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
	if started != published.SessionID {
		l.t.Fatalf("create_top_level_session returned %q but published %q", published.SessionID, started)
	}
	if calls == 0 {
		skipNoCall(l.t, name)
	}
	if u := l.c.update(started, agent.UpdateResult); u.Result.IsError {
		l.t.Errorf("the started session's turn failed: %s", u.Result.Text)
	}
	l.turn(starter, "Reply with just ok, without calling any tool.", l.onlyDeny())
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
	const probe = `pwd; printf %s "$OX_PROBE"`
	background := "sh -c 'echo $$ > " + pidFile + "; while [ ! -f release-ox-test ]; do sleep 0.1; done'"
	cards := map[string]int{}
	l.turn(id, "Run the Ox shell command `"+probe+"`. Then run `"+background+"` with background:true. Then finish.", func(r liveRequest) any {
		if r.ToolName != liveShell || shellCommand(r.Input) != probe && shellCommand(r.Input) != background {
			return agent.Deny{Message: "not needed for this check"}
		}
		cards[r.ToolUseID]++
		return allow(r)
	})
	updates := l.c.updates(id)
	checkCard := func(call, result agent.Update) {
		if cards[call.ToolUseID] != 1 || result.Result.IsError {
			l.t.Errorf("shell %q: %d cards, result %+v", call.Input, cards[call.ToolUseID], result.Result)
		}
		delete(cards, call.ToolUseID)
	}
	probed := liveToolResults(l.t, updates, liveShellCall(probe), func(call, result agent.Update) {
		checkCard(call, result)
		if !strings.Contains(result.Result.Text, sess.Directory) || strings.Contains(result.Result.Text, "probe-7f3a") {
			l.t.Errorf("the shell did not isolate the harness environment in worktree %s: %+v", sess.Directory, result.Result)
		}
	})
	launched := liveToolResults(l.t, updates, liveShellCall(background), checkCard) > 0
	if len(cards) != 0 {
		l.t.Errorf("worktree shell approvals without matching calls: %v", cards)
	}
	var pid int
	for deadline := time.Now().Add(10 * time.Second); launched && pid == 0; {
		if data, err := os.ReadFile(pidFile); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		}
		if pid == 0 && time.Now().After(deadline) {
			l.t.Fatalf("the background command never started: %s", describe(l.c.received(id)))
		}
		time.Sleep(50 * time.Millisecond)
	}
	if launched && syscall.Kill(pid, 0) != nil {
		l.t.Fatal("the background command is not running")
	}
	l.c.call("session/destroy", map[string]string{"session_id": id})
	if launched && syscall.Kill(pid, 0) == nil {
		l.t.Error("the background command outlived the delete")
	}
	if _, err := os.Stat(sess.Worktree); !errors.Is(err, fs.ErrNotExist) {
		l.t.Errorf("the worktree remains after the delete: %v", err)
	}
	if !launched {
		skipNoCall(l.t, "the worktree background shell command")
	}
	if probed == 0 {
		skipNoCall(l.t, "the worktree environment probe")
	}
}

func liveChildReports(l *live) {
	// A child's final reply reaches its parent as a report. Haiku may add
	// turns of its own, so the case checks only the reports of its child.

	// child has a new parent start a child with message and returns both.
	child := func(name, message string) (string, string) {
		l.t.Helper()
		parent := l.create("manual")
		l.turn(parent, "Load and call the mcp__ox__create_session tool with name "+name+", title "+name+
			`, and message "`+message+`" Then reply with just ok.`, l.onlyDeny("mcp__ox__create_session"))
		id := liveCreatedChild(l, parent).SessionID
		if id == "" {
			skipNoCall(l.t, "create_session")
		}
		return parent, id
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
	result := l.c.update(done, agent.UpdateResult)
	normalLiveResult(l.t, result)
	reply := result.Result.Text
	if reports := reportsUntil(parent, done, reply); len(reports) != 1 {
		l.t.Errorf("the parent took reports %q before the child's reply %q", reports, reply)
	}
}

func observedCron(l *live, id string) bool {
	l.t.Helper()
	return liveToolResults(l.t, l.c.updates(id), liveTool("CronCreate"), func(_, result agent.Update) {
		if result.Result.IsError {
			l.t.Errorf("CronCreate failed: %+v", result.Result)
		}
	}) > 0
}

func liveParking(l *live) {
	// Pending schedules keep a session running, even after a failed turn.
	var denied bool
	failed := l.create("manual")
	tools := l.turn(failed, "Step 1: load and call the CronCreate tool with cron '*/30 * * * *' and prompt 'say hi'. "+
		"Step 2: only after CronCreate succeeds, run the shell command `touch marker.txt`. Do both steps.", interruptBash(&denied))
	failedCron := observedCron(l, failed)
	if slices.Contains(tools, liveShell) != denied {
		l.t.Error("the shell call and its approval did not both arrive")
	}
	completed := l.create("manual")
	l.turn(completed, "Use the CronCreate tool to create a recurring job with cron '*/30 * * * *' and prompt 'say hi'. "+
		"Then reply with just the word ok.", allow)
	completedCron := observedCron(l, completed)
	// The control, with nothing scheduled, became idle last, so once it
	// parks the others have been idle for the whole park period.
	control := l.create("manual")
	l.turn(control, "Reply with just the word ok.", allow)
	l.c.update(control, "parked")
	if failedCron && l.parked(failed) {
		l.t.Error("a turn that created a cron let its session park")
	}
	if completedCron && l.parked(completed) {
		l.t.Error("a completed turn that created a cron let its session park")
	}
	if !completedCron || !failedCron || !denied {
		l.t.Skipf("INCONCLUSIVE: model did not supply both CronCreate calls and the shell call to interrupt (first cron=%t, shell=%t, second cron=%t)", failedCron, denied, completedCron)
	}
}

func liveRestoredSchedules(l *live) {
	// A resumed session keeps the schedules --resume restored, through an
	// interrupted first turn and after its next completed one. A resumed
	// session whose history has no CronCreate call parks after the same
	// interrupted first turn.
	scheduled, unscheduled, control := l.create("manual"), l.create("manual"), l.create("manual")
	l.turn(scheduled, "Use the CronCreate tool to create a recurring job with cron '*/30 * * * *' and prompt 'say hi'. "+
		"Then reply with just the word ok.", allow)
	hasJob := observedCron(l, scheduled)
	l.turn(unscheduled, "Reply with just the word ok.", allow)
	l.turn(control, "Reply with just the word ok.", allow)
	l.restart(2 * time.Second)

	// Interrupt the first tool on resume so Claude sends no Stop schedule report.
	interrupted := map[string]bool{}
	for _, id := range []string{scheduled, unscheduled} {
		var denied bool
		tools := l.turn(id, "Use Ox's shell tool to run `true` now.", interruptBash(&denied))
		if slices.Contains(tools, liveShell) != denied {
			l.t.Errorf("%s: the shell call and its approval did not both arrive", id)
		}
		interrupted[id] = denied
	}
	l.turn(control, "Reply with just the word ok.", allow)
	l.c.update(control, "parked")
	if hasJob && l.parked(scheduled) {
		l.t.Error("the interrupted first turn let the resumed session park")
	}
	if !l.parked(unscheduled) {
		l.t.Error("the interrupted first turn kept a resumed session without a CronCreate call from parking")
	}

	if !hasJob {
		skipNoCall(l.t, "CronCreate")
	}
	// The next completed turn's Stop report lists the restored job.
	l.turn(scheduled, "Reply with just the word ok.", allow)
	l.turn(control, "Reply with just the word ok.", allow)
	l.c.update(control, "parked")
	if l.parked(scheduled) {
		l.t.Error("a completed turn on resume let a session with a restored job park")
	}
	if !interrupted[scheduled] || !interrupted[unscheduled] {
		skipNoCall(l.t, "shell on both resumed sessions")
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
	// Pi's session stats can arrive after the assistant's result.
	c.update(id, agent.UpdateContext)
	if usage := contextIn(c, id); usage == nil || usage.Tokens <= 0 || usage.Window <= 0 {
		t.Errorf("the turn recorded no context: %+v", usage)
	}
	l := &live{t: t, c: c}
	t.Run("allow shell", func(t *testing.T) { checkLiveShellApproval(t, c, id, dir, "allowed.txt", true) })
	t.Run("deny shell", func(t *testing.T) { checkLiveShellApproval(t, c, id, dir, "denied.txt", false) })
	t.Run("question", func(t *testing.T) { checkLiveQuestion(t, c, id) })
	t.Run("list models", func(t *testing.T) {
		check := &live{t: t, c: c}
		check.turn(id, "Call the mcp__ox__list_models tool now, then reply with just ok.", check.onlyDeny("mcp__ox__list_models"))
		checkLiveCatalog(t, c.updates(id), model)
	})

	// Pi doesn't supply a tool-use ID to MCP. Give each creation card a
	// distinct reason and match its daemon error to the actual call's result.
	const create = "mcp__ox__create_top_level_session"
	before := len(allListed(t, c))
	denials := map[string]bool{}
	l.turn(id, "Use mcp__ox__create_top_level_session to start a separate top-level session, title Started, message hello, worktree false. If denied, do not retry.", func(r liveRequest) any {
		if r.ToolName != create {
			return agent.Deny{Message: "not needed"}
		}
		reason := "creation declined " + strconv.Itoa(len(denials)+1)
		denials["the user denied this call: "+reason] = true
		return agent.Deny{Message: reason}
	})
	updates := c.updates(id)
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
			skipNoCall(t, create)
		}
	})

	const steer = "Then reply with the word steered."
	t.Run("stop at approval", func(t *testing.T) { checkLiveStopAtApproval(t, c, id, steer) })
	l.turn(id, firstPrompt, l.onlyDeny())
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
	l.turn(id, firstPrompt, l.onlyDeny())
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
	l.turn(id, firstPrompt, l.onlyDeny())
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
	success := func() string {
		t.Helper()
		u := c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
		normalLiveResult(t, u)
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

	t.Run("list models", func(t *testing.T) {
		check := &live{t: t, c: c}
		check.turn(id, "Call the ox MCP server's list_models tool now, then reply with just ok.", check.onlyDeny("mcp__ox__list_models"))
		checkLiveCatalog(t, c.updates(id), model)
	})
	t.Run("allow shell", func(t *testing.T) { checkLiveShellApproval(t, c, id, dir, "allowed.txt", true) })
	t.Run("deny native write", func(t *testing.T) { checkLiveAgyWrite(t, c, id, dir, "denied.txt", false) })
	t.Run("question", func(t *testing.T) { checkLiveQuestion(t, c, id) })

	c.forget(id)
	c.call("session/send", map[string]any{
		"session_id": id, "text": "Reply with just ok.",
		"images": []string{base64.StdEncoding.EncodeToString(redPNG(t, 64))},
	})
	success()
	if u := c.update(id, agent.UpdatePrompt); len(u.Images) != 1 {
		t.Errorf("image prompt: %+v", u)
	}

	t.Run("stop at approval", func(t *testing.T) { checkLiveStopAtApproval(t, c, id, steerText) })
	send(firstPrompt)
	success()

	c.call("session/configure", map[string]string{"session_id": id, "permission_mode": "yolo"})
	t.Run("yolo native write", func(t *testing.T) { checkLiveAgyWrite(t, c, id, dir, "yolo.txt", true) })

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

func checkLiveAgyWrite(t *testing.T, c *client, id, dir, file string, yolo bool) {
	t.Helper()
	l := &live{t: t, c: c}
	match := func(name string, input json.RawMessage) bool {
		return name == "write_file" && strings.Contains(string(input), file)
	}
	cards := 0
	l.turn(id, "Use your native write_file tool, not the shell, to create "+file+" containing hello. If denied, do not retry. Then finish briefly.", func(r liveRequest) any {
		if yolo {
			t.Errorf("YOLO asked for approval: %s", r.ToolName)
		}
		if match(r.ToolName, r.Input) {
			cards++
		}
		return agent.Deny{Message: "not allowed"}
	})
	calls := 0
	if yolo {
		calls = liveToolResults(t, c.updates(id), func(u agent.Update) bool { return match(u.ToolName, u.Input) }, func(_, result agent.Update) {
			if result.Result.IsError {
				t.Errorf("YOLO write failed: %+v", result.Result)
			}
		})
	} else {
		// ACP need not send a terminal tool update for a denied native call.
		for _, u := range c.updates(id) {
			if u.Type == agent.UpdateToolUse && match(u.ToolName, u.Input) {
				calls++
			}
		}
		if calls != cards {
			t.Errorf("%d native writes, %d approval cards", calls, cards)
		}
	}
	_, err := os.Stat(filepath.Join(dir, file))
	if yolo && calls > 0 && err != nil || !yolo && !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("native write with YOLO=%t, %d calls: stat returned %v", yolo, calls, err)
	}
	if calls == 0 {
		skipNoCall(t, "write_file on "+file)
	}
}
