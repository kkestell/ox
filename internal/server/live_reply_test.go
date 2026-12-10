package server

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

// TestLiveReplyAudience observes both sides: what the child took and what
// actually started a model turn on its parked parent.
func TestLiveReplyAudience(t *testing.T) {
	withLiveFamily(t, func(t *testing.T, name string, serve serveFamily) {
		t.Helper()
		s, c, _ := serve()
		prepareLiveParent(t, c)
		fromParent := attach(t, s, liveParent)
		sendUser := func(text string) {
			c.call("session/send", map[string]string{"session_id": liveChild, "text": text})
		}
		// Don't wait for a missing input or approval after an error or an early result.
		wait := func(id, kind string) agent.Update {
			t.Helper()
			u := c.updateWhere(id, func(u agent.Update) bool {
				return u.Type == kind || u.Type == agent.UpdateExited || u.Type == agent.UpdateResult || u.Type == agent.UpdateApproval
			})
			if u.Type != kind || u.Type == agent.UpdateResult && (u.Result.IsError || u.Result.Interrupted) {
				t.Fatalf("%s: wanted %s, got %s: result %+v, error %q", id, kind, u.Type, u.Result, u.Error)
			}
			return u
		}
		unread := func() int64 { return listed(t, c, liveChild).Unread }
		markRead := func() {
			t.Helper()
			position := unread()
			if position == 0 {
				t.Fatal("user-prompted child turn was not unread")
			}
			c.call("session/mark_read", map[string]any{"session_id": liveChild, "through": position})
			if unread() != 0 {
				t.Fatal("child stayed unread after marking it read")
			}
		}
		takeReport := func(text string) {
			t.Helper()
			got := wait(liveParent, agent.UpdatePrompt)
			want := agent.Report{From: liveChild, FromName: "child", FromLabel: "Child", Text: text}
			if !slices.Equal(got.Reports, []agent.Report{want}) {
				t.Fatalf("parent took %+v, want %+v", got.Reports, want)
			}
			wait(liveParent, agent.UpdateResult)
			c.update(liveParent, agent.UpdateParked)
		}

		t.Log("a user-only child turn stays unread, without starting the parked parent")
		sendUser("What is two plus two? Give only the number.")
		wait(liveChild, agent.UpdateResult)
		c.update(liveChild, agent.UpdateParked)
		markRead()
		if state := listed(t, c, liveParent).State; state != agent.StateParked {
			t.Fatalf("direct question woke the parent: %s", state)
		}

		// The explicit report is a delivery barrier: any automatic report of the
		// user's turn would reach the parent before or alongside it.
		const update = "First arithmetic check complete; more checks are pending."
		if text, refused := attach(t, s, liveChild).tool("report_to_parent", map[string]string{"text": update}); refused {
			t.Fatal(text)
		}
		takeReport(update)

		t.Log("a parent-only turn sends its actual reply to the parked parent")
		fromParent.messageChild(liveChild, "What is three plus three? Give only the number.")
		reply := wait(liveChild, agent.UpdateResult).Result.Text
		takeReport(reply)
		if unread() != 0 {
			t.Fatal("parent-only child turn was unread")
		}

		t.Log("a user steer taken during a parent-started turn leaves an unread reply and wakes the parent with only the notice")
		shell := map[string]string{"pi": "bash", "claude": "Bash", "ur": "shell"}[name]
		fromParent.messageChild(liveChild, "Use the "+shell+" tool to run `touch audience-check.txt`, then reply briefly. This is a new task.")
		asked := wait(liveChild, agent.UpdateApproval)
		const steer = "When the command finishes, tell me whether it succeeded in one word."
		sendUser(steer)
		var request liveRequest
		if err := json.Unmarshal(asked.Request, &request); err != nil {
			t.Fatal(err)
		}
		c.call("session/approve", map[string]any{"session_id": liveChild, "request_id": asked.RequestID, "response": allow(request)})
		for {
			u := wait(liveChild, agent.UpdatePrompt)
			if u.Text == steer && fromUser(u) {
				break
			}
		}
		wait(liveChild, agent.UpdateResult)
		takeReport(sharedTurnNotice)
		markRead()

		var parent struct{ History []agent.Update }
		if err := json.Unmarshal(c.call("session/get", map[string]string{"session_id": liveParent}), &parent); err != nil {
			t.Fatal(err)
		}
		if prompts := reportPrompts(parent.History); len(prompts) != 3 {
			t.Fatalf("parked parent processed %d report batches, want 3: %+v", len(prompts), prompts)
		}
	})
}
