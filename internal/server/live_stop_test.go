package server

import (
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/store"
	"github.com/kkestell/ox/internal/ur"
)

// TestLiveStopContract drives genuine harness processes but makes the MCP calls
// itself, so routing and pause assertions do not depend on model tool selection.
func TestLiveStopContract(t *testing.T) {
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real harnesses")
	}
	bin := shortDir(t)
	forwarder := buildForwarder(t, bin)
	for _, name := range []string{"pi", "claude", "ur"} {
		t.Run(name, func(t *testing.T) {
			cfg, err := config.Load(filepath.Join(t.TempDir(), "none.json"))
			if err != nil {
				t.Fatal(err)
			}
			var h agent.Harness
			var model string
			switch name {
			case "claude":
				model = haiku
				h = claude.Harness("claude", true, "", noKey)
			case "pi":
				model = "opencode-go/claude-haiku-5-5"
				dir := t.TempDir()
				if err := pi.WriteExtension(filepath.Join(dir, "ox.js")); err != nil {
					t.Fatal(err)
				}
				// A genuine Pi extension aborts a streaming response independently
				// of Ox. The normal Ox extension still handles every adapter event.
				extension := filepath.Join(dir, "test-stop.js")
				if err := os.WriteFile(extension, []byte(`import ox from "./ox.js";
export default function(pi) {
  ox(pi);
  let abort = false;
  pi.on("before_agent_start", event => { abort = event.prompt.startsWith("External abort test:"); });
  pi.on("message_update", (event, ctx) => {
    if (abort && event.assistantMessageEvent.type === "text_delta") {
      abort = false;
      ctx.abort();
    }
  });
}
`), 0o600); err != nil {
					t.Fatal(err)
				}
				h = pi.Harness("pi", extension, "", []string{model}, autocheck.Decider{})
				cfg.Harnesses["pi"] = config.Harness{Command: "pi", Models: []config.Model{{ID: model, Name: "Haiku", Efforts: []config.Option{{ID: "low", Name: "Low"}}}}}
			case "ur":
				model = "deepseek/deepseek-v4.1-flash-1017"
				key := os.Getenv("OPENROUTER_API_KEY")
				if key == "" {
					t.Fatal("OPENROUTER_API_KEY is not set; make test-live loads it from .env")
				}
				command := filepath.Join(t.TempDir(), "ur")
				if out, err := exec.Command("go", "build", "-race", "-o", command, "../../cmd/ur").CombinedOutput(); err != nil {
					t.Fatalf("build ur: %v\n%s", err, out)
				}
				h = ur.Harness(command, "", "", t.TempDir(), cfg.Harnesses["ur"].Providers(), openrouter.NewMemory(key).Get)
			}
			cfg.Titling = config.Titling{Harness: name, Model: model, Effort: "low"}
			st := openStore(t)
			parent, child := "live-parent", "live-child"
			record := func(id string) *store.Session {
				return &store.Session{ID: id, Harness: name, Model: model, Effort: "low", PermissionMode: agent.Manual}
			}
			p, k := record(parent), record(child)
			k.Child = &store.Child{ParentID: parent, Name: "child", Title: "Child"}
			storeParked(t, st, t.TempDir(), p, k)
			mcp := MCP{Forwarder: forwarder, Socket: filepath.Join(shortDir(t), "oxd.sock")}
			serve := func() (*Server, *client, func()) {
				t.Helper()
				s, err := newServer(st, cfg, time.Second, map[string]agent.Harness{name: h}, mcp)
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
				return s, connect(t, s), func() { s.Close(); listener.Close() }
			}
			s, c, shutdown := serve()
			fromParent := attach(t, s, parent)
			params := func(id string) map[string]string { return map[string]string{"session_id": id} }
			send := func(id, text string) string {
				t.Helper()
				c.forget(id)
				var sent struct {
					MessageID string `json:"message_id"`
				}
				json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": text}), &sent)
				return sent.MessageID
			}
			wait := func(id, kind string) agent.Update {
				t.Helper()
				u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == kind || u.Type == agent.UpdateExited })
				if u.Type == agent.UpdateExited {
					t.Fatalf("%s exited while waiting for %s: %s", id, kind, u.Error)
				}
				return u
			}
			stop := func(id, messageID string) {
				t.Helper()
				c.call("session/interrupt", params(id))
				u := wait(id, agent.UpdateResult)
				if u.MessageID != messageID || !u.Result.Interrupted || !u.Result.StopRequested || !listed(t, c, id).Paused {
					t.Fatalf("Stop of %s: result for %s: %+v, paused %v", messageID, u.MessageID, u.Result, listed(t, c, id).Paused)
				}
				c.idle(id)
			}
			refused := func() {
				t.Helper()
				if text, failed := fromParent.tool("send_message", map[string]string{"to": child, "text": "machine start"}); !failed || text != errPaused.Error() {
					t.Fatalf("paused child send: %q, refused %v", text, failed)
				}
			}
			long := "Write the numbers from 1 to 200 in words, one per line. Do not call any tools."
			t.Log("Stop a streaming child; reject machine starts and preserve pause through parking and restart")
			id := send(child, long)
			wait(child, "text_delta")
			stop(child, id)
			refused()
			got := reportsTaken(t, c, parent, map[string]int{child: 1})
			if reports := slices.Concat(reportPrompts(got)...); len(reports) != 1 || reports[0].Text != "Notice from Ox: The user stopped this turn." {
				t.Fatalf("Stop report: %+v", reports)
			}
			wait(child, agent.UpdateParked)
			refused()
			shutdown()
			s, c, _ = serve()
			fromParent = attach(t, s, parent)
			if !listed(t, c, child).Paused {
				t.Fatal("restart lost paused state")
			}
			refused()
			c.call("session/resume", params(child))
			if entry := listed(t, c, child); entry.Paused || entry.State != agent.StateParked {
				t.Fatalf("Resume without reports started a turn: %+v", entry)
			}
			c.call("session/interrupt", params(child))
			if listed(t, c, child).Paused {
				t.Fatal("idle Stop paused a parked session")
			}
			t.Log("Hold a child's drop and Stop reports until the parent resumes")
			id = send(parent, long)
			wait(parent, "text_delta")
			stop(parent, id)
			c.forget(parent)
			tool := map[string]string{"pi": "bash", "claude": "Bash", "ur": "shell"}[name]
			id = send(child, "Use the "+tool+" tool to run `ping -c 30 127.0.0.1`, then reply with just the word done.")
			approval := c.updateWhere(child, func(u agent.Update) bool {
				return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
			})
			if approval.Type != agent.UpdateApproval {
				t.Fatalf("shell setup did not reach approval: %s, result %+v, error %s", approval.Type, approval.Result, approval.Error)
			}
			var request liveRequest
			json.Unmarshal(approval.Request, &request)
			c.call("session/approve", map[string]any{"session_id": child, "request_id": approval.RequestID, "response": allow(request)})
			if text, failed := fromParent.tool("send_message", map[string]string{"to": child, "text": "queued message"}); failed {
				t.Fatal(text)
			}
			wait(child, agent.UpdatePromptQueued)
			wait(child, agent.UpdatePromptQueued)
			stop(child, id)
			if u := wait(child, agent.UpdatePromptCancelled); u.Text != "queued message" {
				t.Fatalf("Stop dropped %+v", u)
			}
			wait(parent, agent.UpdateParked)
			c.call("session/resume", params(parent))
			first := c.next(func(m message) bool {
				return m.sessionID() == parent && (m.Method == "session/resumed" || m.Method == "session/update" && strings.Contains(string(m.Params), `"type":"prompt_queued"`))
			})
			if first.Method != "session/resumed" {
				t.Fatalf("parent woke before Resume: %s", first.Params)
			}
			got = reportsTaken(t, c, parent, map[string]int{child: 2})
			if reports := slices.Concat(reportPrompts(got)...); len(reports) != 2 || !slices.ContainsFunc(reports, func(r agent.Report) bool {
				return strings.Contains(r.Text, "queued message")
			}) || !slices.ContainsFunc(reports, func(r agent.Report) bool {
				return r.Text == "Notice from Ox: The user stopped this turn."
			}) {
				t.Fatalf("deferred reports: %+v", reports)
			}
			if name == "pi" {
				t.Log("A Pi extension aborts a real streaming run without an Ox Stop")
				c.forget(parent)
				id = send(child, "External abort test: "+long)
				u := wait(child, agent.UpdateResult)
				if u.MessageID != id || !u.Result.Interrupted || u.Result.StopRequested || listed(t, c, child).Paused {
					t.Fatalf("unrequested Pi abort: %+v", u)
				}
				c.idle(child)
				got = reportsTaken(t, c, parent, map[string]int{child: 1})
				const unknown = "Notice from Ox: This turn was interrupted; the cause is unknown."
				if reports := slices.Concat(reportPrompts(got)...); len(reports) != 1 || reports[0].Text != unknown {
					t.Fatalf("unknown abort report: %+v", reports)
				}
				if text, failed := fromParent.tool("read_session", map[string]string{"to": child}); failed || !strings.Contains(text, unknown) {
					t.Fatalf("unknown abort transcript: %q, refused %v", text, failed)
				}
				t.Log("Stop while Pi is waiting on approval with input queued")
				c.forget(parent)
				id = send(child, "Use the bash tool to run `ping -c 25 127.0.0.1`, then reply with just the word done.")
				approval := c.updateWhere(child, func(u agent.Update) bool {
					return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
				})
				if approval.Type != agent.UpdateApproval {
					t.Fatalf("shell setup did not reach approval: %s, result %+v, error %s", approval.Type, approval.Result, approval.Error)
				}
				if text, failed := fromParent.tool("send_message", map[string]string{"to": child, "text": "queued at approval"}); failed {
					t.Fatal(text)
				}
				c.call("session/interrupt", params(child))
				var paused bool
				for _, m := range c.received(child) {
					if m.Method == "session/paused" {
						paused = true
					}
					var u agent.Update
					json.Unmarshal(m.Params, &u)
					if paused && u.Type == agent.UpdatePrompt && u.Text == "queued at approval" {
						t.Fatalf("Pi took an untaken steer after Stop: %+v", u)
					}
				}
				u = wait(child, agent.UpdateResult)
				if u.MessageID != id || !u.Result.Interrupted || !u.Result.StopRequested {
					t.Fatalf("approval Stop for %s: %+v", u.MessageID, u.Result)
				}
				if dropped := wait(child, agent.UpdatePromptCancelled); dropped.Text != "queued at approval" {
					t.Fatalf("approval Stop dropped %+v", dropped)
				}
				c.idle(child)
				reportsTaken(t, c, parent, map[string]int{child: 2})
			}
			t.Log("Repeated Stop, direct send, and natural completion on the same session")
			for i := range 3 {
				id = send(parent, long)
				wait(parent, "text_delta")
				stop(parent, id)
				id = send(parent, firstPrompt)
				u := wait(parent, agent.UpdateResult)
				if u.MessageID != id || u.Result.IsError || u.Result.Interrupted || u.Result.StopRequested || listed(t, c, parent).Paused {
					t.Fatalf("cycle %d, resumed result: %+v", i, u)
				}
				c.idle(parent)
			}
			t.Log("Race Stop with the final token of a short reply")
			var natural, interrupted int
			for i := range 3 {
				id = send(parent, firstPrompt)
				wait(parent, "text_delta")
				c.call("session/interrupt", params(parent))
				u := wait(parent, agent.UpdateResult)
				if u.MessageID != id || u.Result.Interrupted && (!u.Result.StopRequested || !listed(t, c, parent).Paused) || !u.Result.Interrupted && u.Result.IsError {
					t.Fatalf("race %d: result for %s: %+v", i, u.MessageID, u.Result)
				}
				if u.Result.Interrupted {
					interrupted++
				} else {
					natural++
				}
				c.idle(parent)
				c.call("session/resume", params(parent))
			}
			t.Logf("completion races: %d natural completions, %d attributed interruptions", natural, interrupted)
		})
	}
}
