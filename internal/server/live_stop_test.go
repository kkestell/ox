package server

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/store"
)

const liveParent, liveChild = "live-parent", "live-child"

type serveFamily func() (*Server, *client, func())

// withLiveFamily gives each harness a fresh parent and child, both parked.
func withLiveFamily(t *testing.T, check func(*testing.T, string, serveFamily)) {
	t.Helper()
	if os.Getenv("OX_LIVE") == "" {
		t.Skip("set OX_LIVE=1 to run against real harnesses")
	}
	bin := shortDir(t)
	forwarder := buildForwarder(t, bin)
	for _, name := range []string{"pi", "claude"} {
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
				h = claude.Harness("claude", true, "")
			case "pi":
				model = liveModel("OX_LIVE_PI_MODEL", "opencode-go/claude-haiku-5-5")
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
  let shell = false;
  pi.on("before_agent_start", event => {
    abort = event.prompt.includes("External abort test:");
    shell = event.prompt.includes("Stop at approval fixture:");
  });
  // Select one call for the approval fixture. Pi still executes the call,
  // waits for Ox's approval, queues the steer, and processes the interrupt.
  pi.on("message_end", ({ message }) => {
    if (!shell || message.role !== "assistant") return;
    shell = false;
    if (message.stopReason !== "stop" && message.stopReason !== "toolUse") return;
    const call = { type: "toolCall", id: "stop_approval", name: "mcp__ox__shell", arguments: { command: "true" } };
    return { message: { ...message, stopReason: "toolUse", content: [call] } };
  });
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
				h = pi.Harness("pi", extension, "", []string{model})
				cfg.Harnesses["pi"] = config.Harness{Command: "pi", Models: []config.Model{{ID: model, Name: "Haiku", Efforts: []config.Option{{ID: "low", Name: "Low"}}}}}
			}
			cfg.Titling = config.Titling{Harness: name, Model: model, Effort: "low"}
			st := openStore(t)
			record := func(id string) *store.Session {
				return &store.Session{ID: id, Harness: name, Model: model, Effort: "low", PermissionMode: agent.Manual}
			}
			p, k := record(liveParent), record(liveChild)
			k.Child = &store.Child{ParentID: liveParent, Name: "child", Title: "Child"}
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
			check(t, name, serve)
		})
	}
}

// The parent has more tests for its child. Without this context, a real model
// can reasonably archive its child or start sending it more work on any report.
func prepareLiveParent(t *testing.T, c *client) {
	t.Helper()
	c.call("session/send", map[string]string{"session_id": liveParent, "text": "I am testing your child and will send it more work myself. Leave it unarchived. For every report or notice you receive, just acknowledge it briefly. Do not use any tools or send messages. Keep doing this until I say the tests are over."})
	c.idle(liveParent)
	c.update(liveParent, agent.UpdateParked)
	c.forget(liveParent)
}

// A foreground call holds the harness at a known step until the test releases it.
func TestLiveSteering(t *testing.T) {
	withLiveFamily(t, func(t *testing.T, name string, serve serveFamily) {
		t.Helper()
		s, c, _ := serve()
		prepareLiveParent(t, c)
		parent := attach(t, s, liveParent)
		dir := listed(t, c, liveChild).Directory
		params := map[string]string{"session_id": liveChild}
		read := func() string {
			t.Helper()
			text, failed := parent.tool("read_session", map[string]string{"to": liveChild})
			if failed {
				t.Fatal(text)
			}
			return text
		}
		queue := func() []agent.Input {
			t.Helper()
			var snap struct{ Queued []agent.Input }
			if err := json.Unmarshal(c.call("session/get", params), &snap); err != nil {
				t.Fatal(err)
			}
			return snap.Queued
		}
		next := func(want string, allowMoreCalls bool) agent.Update {
			t.Helper()
			for {
				u := c.updateWhere(liveChild, func(agent.Update) bool { return true })
				t.Logf("%s %s %s %s", u.Time.Format("15:04:05.000"), u.Type, u.MessageID, u.ToolUseID)
				switch u.Type {
				case agent.UpdateApproval:
					var r liveRequest
					if err := json.Unmarshal(u.Request, &r); err != nil {
						t.Fatal(err)
					}
					c.call("session/approve", map[string]any{"session_id": liveChild, "request_id": u.RequestID, "response": allow(r)})
				case agent.UpdatePromptQueued, agent.UpdatePrompt, agent.UpdateToolUse, agent.UpdateToolResult, agent.UpdateResult, agent.UpdateExited, agent.UpdatePromptCancelled:
					extraCall := allowMoreCalls && (u.Type == agent.UpdateToolUse || u.Type == agent.UpdateToolResult)
					if u.Type != want && !extraCall {
						t.Fatalf("expected %s, got %+v", want, u)
					}
				}
				if u.Type == want {
					return u
				}
			}
		}
		expect := func(kind string) agent.Update { t.Helper(); return next(kind, false) }
		for _, source := range []string{"later", "user", "parent", "replace", "stop"} {
			t.Log(source)
			if source == "replace" {
				checkLiveReplacement(t, s, c, dir)
				c.forget(liveChild)
				continue
			}
			// The gate expires even if the test or the harness exits without releasing it.
			script := "touch started-" + source + "\nfor i in $(seq 1 300); do test -f release-" + source + " && exit 0; sleep 0.1; done\nexit 1\n"
			file := "gate-" + source + ".sh"
			if err := os.WriteFile(filepath.Join(dir, file), []byte(script), 0o600); err != nil {
				t.Fatal(err)
			}
			original := sendUserPrompt(t, c, liveChild, "Run two separate foreground shell calls. First use shell to run exactly `sh "+file+"`, waiting for its completion, not in the background. After it finishes use shell to run `ls "+file+"`. Then finish. Do not combine these calls.")
			expect(agent.UpdatePromptQueued)
			expect(agent.UpdatePrompt)
			first := expect(agent.UpdateToolUse)
			expect(agent.UpdateApproval)
			deadline := time.Now().Add(20 * time.Second)
			for {
				if _, err := os.Stat(filepath.Join(dir, "started-"+source)); err == nil {
					break
				} else if !os.IsNotExist(err) {
					t.Fatal(err)
				}
				if time.Now().After(deadline) {
					t.Fatalf("approved call did not enter %s: %s", file, first.Input)
				}
				time.Sleep(20 * time.Millisecond)
			}
			const correction = "Also report the name of the file you listed."
			message := map[string]string{"to": liveChild, "text": correction}
			const aText, bText = "Reply briefly with a fruit name. Do not use tools.", "Reply briefly with a color. Do not use tools."
			var later []followUp
			if source != "parent" {
				a := queueLater(t, c, liveChild, aText)
				b := queueLater(t, c, liveChild, "Reply with a number.")
				c.call("session/edit_follow_up", map[string]string{"session_id": liveChild, "message_id": b, "text": bText})
				if source == "later" {
					third := queueLater(t, c, liveChild, bText)
					c.call("session/remove_follow_up", map[string]string{"session_id": liveChild, "message_id": third})
				}
				later = readQueues(t, c, liveChild).FollowUps
				if len(later) != 2 || later[0].MessageID != a || later[1].MessageID != b || later[1].Text != bText {
					t.Fatalf("follow-ups: %+v", later)
				}
			}
			if source == "stop" {
				c.call("session/interrupt", params)
				if text, failed := parent.tool("send_message", message); !failed || text != errPaused.Error() {
					t.Fatalf("send after Stop: %q, refused %v", text, failed)
				}
				if !listed(t, c, liveChild).Paused || len(queue()) != 0 || len(readQueues(t, c, liveChild).FollowUps) != 0 {
					t.Fatal("refused send resumed child or queued an input")
				}
				break
			}
			var id, receipt, from string
			switch source {
			case "user":
				id = sendUserPrompt(t, c, liveChild, correction)
			case "parent":
				from = liveParent
				var failed bool
				receipt, failed = parent.tool("send_message", message)
				if failed {
					t.Fatal(receipt)
				}
			}
			if source != "later" {
				queued := expect(agent.UpdatePromptQueued)
				if source == "parent" {
					id = queued.MessageID
					page := read()
					if receipt != "Accepted "+id+" for "+liveChild+"." || !strings.HasSuffix(page, "1 queued; waiting: "+id+")") || strings.Contains(page, "[taken "+id+"]") {
						t.Fatalf("receipt %q; waiting page: %s", receipt, page)
					}
				}
				if q := queue(); len(q) != 1 || id == "" || id != queued.MessageID || q[0].MessageID != id || q[0].From != from || q[0].Text != correction {
					t.Fatalf("waiting for %s: %+v", id, q)
				}
			}
			if err := os.WriteFile(filepath.Join(dir, "release-"+source), nil, 0o600); err != nil {
				t.Fatal(err)
			}
			if u := expect(agent.UpdateToolResult); u.ToolUseID != first.ToolUseID || u.Result.IsError {
				t.Fatalf("first call: %+v", u)
			}
			if source != "later" {
				if u := expect(agent.UpdatePrompt); u.MessageID != id || u.From != from || u.Text != correction {
					t.Fatalf("taken: %+v", u)
				}
				if source == "parent" {
					if page := read(); !strings.Contains(page, "[taken "+id+"]: "+correction) || strings.Contains(page, "waiting: "+id) {
						t.Fatalf("after uptake: %s", page)
					}
				}
				if source == "user" {
					if rows := readQueues(t, c, liveChild).FollowUps; len(rows) != 2 || rows[0].MessageID != later[0].MessageID || rows[1].MessageID != later[1].MessageID {
						t.Fatalf("steer consumed follow-ups: %+v", rows)
					}
				}
			}
			// The next step can use more tools; their number is the model's choice.
			if u := next(agent.UpdateResult, true); u.Result.IsError || u.Result.Interrupted || (source == "later" && u.MessageID != original) {
				t.Fatalf("turn failed: %+v", u.Result)
			}
			for _, row := range later {
				for _, kind := range []string{agent.UpdatePromptQueued, agent.UpdatePrompt, agent.UpdateResult} {
					u := next(kind, kind == agent.UpdateResult)
					if u.MessageID != row.MessageID || kind != agent.UpdateResult && u.Text != row.Text || kind == agent.UpdateResult && (u.Result.IsError || u.Result.Interrupted) {
						t.Fatalf("follow-up %s: %+v", row.MessageID, u)
					}
				}
			}
			c.idle(liveChild)
		}
	})
}

// The first command promotes; the unanswered second approval holds its turn
// open. Neither the model nor the test has to beat the promotion timer.
func checkLiveReplacement(t *testing.T, s *Server, c *client, dir string) {
	t.Helper()
	observe := connect(t, s)
	params := map[string]string{"session_id": liveChild}
	if err := os.WriteFile(filepath.Join(dir, "gate-replace.sh"), []byte("touch started-replace\nexec sleep 90\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := sendUserPrompt(t, c, liveChild, "Make two separate calls to the Ox shell tool in this exact order. First run `sh gate-replace.sh` in the foreground (no background flag). As soon as the tool returns a result or a process ID, make a second shell call to `touch second-replace`. Do not combine the two calls or wait for a background completion. Then finish briefly.")
	approval := func() agent.Update {
		t.Helper()
		u := c.updateWhere(liveChild, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
		if u.Type != agent.UpdateApproval {
			t.Fatalf("expected managed shell approval: %+v", u)
		}
		return u
	}
	first := approval()
	var req liveRequest
	if err := json.Unmarshal(first.Request, &req); err != nil {
		t.Fatal(err)
	}
	c.call("session/approve", map[string]any{"session_id": liveChild, "request_id": first.RequestID, "response": allow(req)})
	second := approval()
	var snap struct {
		Processes []processRow
		Approvals []agent.Approval
	}
	if err := json.Unmarshal(c.call("session/get", params), &snap); err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(snap.Processes, func(p processRow) bool { return p.Command == "sh gate-replace.sh" && p.State == "background" })
	if i < 0 || len(snap.Approvals) != 1 || snap.Approvals[0].RequestID != second.RequestID {
		t.Fatal(snap)
	}
	if _, err := os.Stat(filepath.Join(dir, "started-replace")); err != nil {
		t.Fatal(err)
	}
	pid := snap.Processes[i].ID
	a := queueLater(t, c, liveChild, "obsolete one")
	b := queueLater(t, c, liveChild, "obsolete two")
	steer := sendUserPrompt(t, c, liveChild, "Obsolete steer: also report the filename.")
	if q := readQueues(t, c, liveChild); len(q.Queued) != 1 || q.Queued[0].MessageID != steer || len(q.FollowUps) != 2 {
		t.Fatal(q)
	}
	id := replacePrompt(t, c, liveChild, "The shell work is over. Reply briefly without tools.")
	c.updateWhere(liveChild, func(u agent.Update) bool {
		return u.Type == agent.UpdateResult && u.MessageID == id || u.Type == agent.UpdateExited
	})
	terminal := func(m message) bool {
		if m.Method != "session/update" || m.sessionID() != liveChild {
			return false
		}
		var p struct{ Processes []processRow }
		json.Unmarshal(m.Params, &p)
		return slices.ContainsFunc(p.Processes, func(row processRow) bool { return row.ID == pid && row.Stopped && row.State != "stopping" })
	}
	c.next(terminal)
	final := readQueues(t, observe, liveChild) // response fences the observer's whole stream
	if len(final.Queued)+len(final.FollowUps)+len(final.Approvals) != 0 {
		t.Fatal(final)
	}
	if _, err := os.Stat(filepath.Join(dir, "second-replace")); !os.IsNotExist(err) {
		t.Fatal("cancelled command launched")
	}
	var sequence []string
	var interrupted, dropped, cancelled, promoted bool
	for _, m := range observe.received(liveChild) {
		if m.Method != "session/update" {
			continue
		}
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if u.ShellCompletion != nil {
			t.Fatal("obsolete process completion", u)
		}
		switch u.Type {
		case agent.UpdateToolResult:
			if u.MessageID == old && u.Result != nil && strings.Contains(u.Result.Text, pid) {
				promoted = true
			}
		case agent.UpdatePrompt:
			if slices.Contains([]string{steer, a, b}, u.MessageID) {
				t.Fatalf("obsolete uptake: %+v", u)
			}
			if u.MessageID == id && !interrupted {
				t.Fatal("replacement taken before interrupted result")
			}
		case agent.UpdateResult:
			if u.MessageID == old {
				interrupted = u.Result.StoppedBy == agent.StoppedByUser && u.Result.Interrupted
			}
			if u.MessageID == id && (u.Result.IsError || u.Result.Interrupted || u.Result.StoppedBy != "") {
				t.Fatal(u)
			}
		case agent.UpdatePromptCancelled:
			if u.MessageID == steer {
				dropped = true
			}
		case agent.UpdateApprovalCancelled:
			if u.RequestID == second.RequestID {
				cancelled = true
			}
		}
		if u.MessageID == id && slices.Contains([]string{"prompt_queued", "prompt", "result"}, u.Type) {
			sequence = append(sequence, u.Type)
		}
		if u.Type == "result" || u.Type == "prompt" || terminal(m) {
			t.Logf("%s %s %s (process %s)", u.Time.Format("15:04:05.000"), u.Type, u.MessageID, pid)
		}
	}
	if !slices.Equal(sequence, []string{"prompt_queued", "prompt", "result"}) || !interrupted || !cancelled || !dropped || !promoted {
		t.Fatalf("handoff %v, interrupted=%t cancelled=%t dropped=%t promoted=%t", sequence, interrupted, cancelled, dropped, promoted)
	}
	for _, u := range final.History {
		if u.ShellCompletion != nil && u.ShellCompletion.ProcessID == pid || u.Type == agent.UpdatePrompt && slices.Contains([]string{steer, a, b}, u.MessageID) {
			t.Fatal(u)
		}
	}
	t.Logf("process %s stopped; old %s, discarded steer %s and follow-ups %s %s; replacement %s completed", pid, old, steer, a, b, id)
}

// The test makes the MCP calls so routing and pause assertions do not depend on model tool selection.
func TestLiveStopContract(t *testing.T) {
	withLiveFamily(t, func(t *testing.T, name string, serve serveFamily) {
		t.Helper()
		parent, child := liveParent, liveChild
		s, c, shutdown := serve()
		prepareLiveParent(t, c)
		fromParent := attach(t, s, parent)
		params := func(id string) map[string]string { return map[string]string{"session_id": id} }
		send := func(id, text string) string {
			t.Helper()
			c.forget(id)
			return sendUserPrompt(t, c, id, text)
		}
		wait := func(id, kind string) agent.Update {
			t.Helper()
			u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == kind || u.Type == agent.UpdateExited })
			if u.Type == agent.UpdateExited {
				t.Fatalf("%s exited while waiting for %s: %s", id, kind, u.Error)
			}
			return u
		}
		streaming := func(id string) {
			t.Helper()
			for {
				u := c.updateWhere(id, func(u agent.Update) bool {
					return u.Type == agent.UpdateTextDelta || u.Type == agent.UpdateReasoningDelta || u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
				})
				switch u.Type {
				case agent.UpdateTextDelta, agent.UpdateReasoningDelta:
					return
				case agent.UpdateApproval:
					c.call("session/approve", map[string]any{"session_id": id, "request_id": u.RequestID, "response": map[string]string{"behavior": "deny", "message": "Answer directly without tools."}})
				default:
					t.Fatalf("%s ended before streaming: %s, result %+v, error %q", id, u.Type, u.Result, u.Error)
				}
			}
		}
		messageChild := func(text string) string {
			t.Helper()
			c.forget(child)
			fromParent.messageChild(child, text)
			return wait(child, agent.UpdatePromptQueued).MessageID
		}
		stop := func(id, messageID string) {
			t.Helper()
			c.call("session/interrupt", params(id))
			u := wait(id, agent.UpdateResult)
			if u.MessageID != messageID || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser || !listed(t, c, id).Paused {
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
		long := "For this reply only, write the numbers from 1 to 200 in words directly in chat, one per line, without tools or files."
		t.Log("Stop a streaming child; reject machine starts and preserve pause through parking and restart")
		id := messageChild(long)
		streaming(child)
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
		t.Log("A parent's interrupt_session stops a child's shell turn and reports the stop and drop to the parent")
		tool := "shell"
		const parentMessage = "The shell task is over. Reply briefly without using tools."
		id = messageChild("The counting task is over. Use the " + tool + " tool to run `ping -c 30 127.0.0.1`, then reply with just the word done.")
		approval := c.updateWhere(child, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
		if approval.Type != agent.UpdateApproval {
			var detail string
			if approval.Result != nil {
				detail = fmt.Sprintf("%+v", *approval.Result)
			}
			t.Fatalf("parent shell setup: type %s message %s (want %s) result %s", approval.Type, approval.MessageID, id, detail)
		}
		var parentRequest liveRequest
		json.Unmarshal(approval.Request, &parentRequest)
		c.call("session/approve", map[string]any{"session_id": child, "request_id": approval.RequestID, "response": allow(parentRequest)})
		if text, failed := fromParent.tool("send_message", map[string]string{"to": child, "text": "queued by parent"}); failed {
			t.Fatal(text)
		}
		wait(child, agent.UpdatePromptQueued)
		if text, failed := fromParent.tool("interrupt_session", map[string]string{"session_id": child, "message": parentMessage}); failed {
			t.Fatal(text)
		}
		if u := wait(child, agent.UpdateResult); u.MessageID != id || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByParent {
			t.Fatalf("parent interrupt for %s: result for %s: %+v", id, u.MessageID, u.Result)
		}
		if dropped := wait(child, agent.UpdatePromptCancelled); dropped.Text != "queued by parent" {
			t.Fatalf("interrupt_session dropped %+v", dropped)
		}
		if listed(t, c, child).Paused {
			t.Fatal("interrupt_session paused the child")
		}
		if u := c.updateWhere(child, func(u agent.Update) bool {
			return u.Type == agent.UpdatePrompt && u.From == parent && u.Text == parentMessage
		}); u.MessageID == "" {
			t.Fatal("child did not take the parent's message")
		}
		c.idle(child)
		got = reportsTaken(t, c, parent, map[string]int{child: 3})
		reports := slices.Concat(reportPrompts(got)...)
		if !slices.ContainsFunc(reports, func(rep agent.Report) bool {
			return rep.Text == "Notice from Ox: The parent session stopped this turn."
		}) || !slices.ContainsFunc(reports, func(rep agent.Report) bool {
			return rep.Text == parentDropNotice+"queued by parent"
		}) {
			t.Fatalf("interrupt_session reports: %+v", reports)
		}
		t.Log("Hold a child's drop notice until the parent resumes")
		id = send(parent, long)
		streaming(parent)
		stop(parent, id)
		c.forget(parent)
		id = send(child, "The counting task is over. Use the "+tool+" tool to run `ping -c 30 127.0.0.1`, then reply with just the word done.")
		approval = c.updateWhere(child, func(u agent.Update) bool {
			return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
		})
		if approval.Type != agent.UpdateApproval {
			t.Fatalf("foreground shell setup: normal_result=%t exited=%t", approval.Result != nil && !approval.Result.IsError && !approval.Result.Interrupted, approval.Type == agent.UpdateExited)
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
		refused()
		const replacement = "The shell task is over. Reply briefly without using tools."
		id = send(child, replacement)
		checkTakenUserPrompt(t, wait(child, agent.UpdatePrompt), id, replacement)
		if listed(t, c, child).Paused {
			t.Fatal("accepted replacement left child paused")
		}
		c.idle(child)
		wait(parent, agent.UpdateParked)
		checkReplacementBeforeReport(t, c, parent, child, stopDropNotice+"queued message")
		if name == "pi" {
			t.Log("A Pi extension aborts a real streaming run without an Ox Stop")
			c.forget(parent)
			id = messageChild("External abort test: " + long)
			u := wait(child, agent.UpdateResult)
			if u.MessageID != id || !u.Result.Interrupted || u.Result.StoppedBy != "" || listed(t, c, child).Paused {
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
			id = send(child, "Stop at approval fixture: acknowledge briefly.")
			approval := c.updateWhere(child, func(u agent.Update) bool {
				return u.Type == agent.UpdateApproval || u.Type == agent.UpdateResult || u.Type == agent.UpdateExited
			})
			var pending liveRequest
			var input struct{ Command string }
			shell := json.Unmarshal(approval.Request, &pending) == nil && pending.ToolName == "mcp__ox__shell"
			fixture := json.Unmarshal(pending.Input, &input) == nil && input.Command == "true"
			if approval.Type != agent.UpdateApproval || !shell || !fixture {
				t.Fatalf("Pi pending approval setup: approval=%t shell=%t fixture=%t normal_result=%t exited=%t", approval.Type == agent.UpdateApproval, shell, fixture, approval.Result != nil && !approval.Result.IsError && !approval.Result.Interrupted, approval.Type == agent.UpdateExited)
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
			if u.MessageID != id || !u.Result.Interrupted || u.Result.StoppedBy != agent.StoppedByUser {
				t.Fatalf("approval Stop for %s: %+v", u.MessageID, u.Result)
			}
			if dropped := wait(child, agent.UpdatePromptCancelled); dropped.Text != "queued at approval" {
				t.Fatalf("approval Stop dropped %+v", dropped)
			}
			c.idle(child)
			got = reportsTaken(t, c, parent, map[string]int{child: 1})
			if reports := slices.Concat(reportPrompts(got)...); len(reports) != 1 || !strings.Contains(reports[0].Text, "Your message began:\n\nqueued at approval") {
				t.Fatalf("approval Stop reports: %+v", reports)
			}
		}
		t.Log("Repeated Stop, direct send, and natural completion on the same session")
		for i := range 3 {
			id = send(parent, long)
			streaming(parent)
			stop(parent, id)
			id = send(parent, firstPrompt)
			u := wait(parent, agent.UpdateResult)
			if u.MessageID != id || u.Result.IsError || u.Result.Interrupted || u.Result.StoppedBy != "" || listed(t, c, parent).Paused {
				t.Fatalf("cycle %d, resumed result: %+v", i, u)
			}
			c.idle(parent)
		}
		t.Log("Race Stop with the final token of a short reply")
		var natural, interrupted int
		for i := range 3 {
			id = send(parent, firstPrompt)
			wait(parent, agent.UpdateTextDelta)
			c.call("session/interrupt", params(parent))
			u := wait(parent, agent.UpdateResult)
			if u.MessageID != id || u.Result.Interrupted && (u.Result.StoppedBy != agent.StoppedByUser || !listed(t, c, parent).Paused) || !u.Result.Interrupted && u.Result.IsError {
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
