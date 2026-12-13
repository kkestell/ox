package server

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/store"
)

func queueLater(t *testing.T, c *client, id, text string, images ...string) string {
	t.Helper()
	var row followUp
	if err := json.Unmarshal(c.call("session/queue_follow_up", map[string]any{"session_id": id, "text": text, "images": images}), &row); err != nil || row.MessageID == "" {
		t.Fatalf("queue reply: %+v, %v", row, err)
	}
	return row.MessageID
}

type queueSnapshot struct {
	FollowUps []followUp `json:"follow_ups"`
	Queued    []agent.Input
	History   []agent.Update
	Approvals []agent.Approval
}

func readQueues(t *testing.T, c *client, id string) queueSnapshot {
	t.Helper()
	var snap queueSnapshot
	if err := json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snap); err != nil {
		t.Fatal(err)
	}
	return snap
}

func checkFollowUpTurns(t *testing.T, c *client, wire *tape, id, original, request string) {
	t.Helper()
	wire.cut()
	const gate = "approve Read {}"
	a := queueLater(t, c, id, gate)
	b := queueLater(t, c, id, gate)
	third := queueLater(t, c, id, "discard")
	patch := func(msg, text string) map[string]string {
		p := map[string]string{"session_id": id, "message_id": msg}
		if text != "" {
			p["text"] = text
		}
		return p
	}
	c.call("session/edit_follow_up", patch(b, "second"))
	if r := c.request("session/remove_follow_up", patch(third, "edit")); r.Error == nil || r.Error.Code != jsonrpc.InvalidParams {
		t.Fatalf("removal with an edit: %+v", r.Error)
	}
	c.call("session/remove_follow_up", patch(third, ""))
	params := map[string]string{"session_id": id}
	wire.call("session/get", params)
	snap := readQueues(t, c, id)
	want := []followUp{{MessageID: a, Text: gate}, {MessageID: b, Text: "second"}}
	if !reflect.DeepEqual(snap.FollowUps, want) || len(snap.Queued) != 0 || len(snap.Approvals) != 1 || snap.Approvals[0].RequestID != request {
		t.Fatalf("queued snapshot: %+v", snap)
	}
	data, _ := json.Marshal(wire.latest("session/follow_ups", id)["follow_ups"])
	var seen []followUp
	json.Unmarshal(data, &seen)
	if !reflect.DeepEqual(seen, want) {
		t.Fatalf("second client saw %+v", seen)
	}
	allow := func(req string) {
		c.call("session/approve", map[string]any{"session_id": id, "request_id": req, "response": map[string]string{"behavior": "allow"}})
	}
	allow(request)
	asked := c.update(id, "approval")
	if rows := readQueues(t, c, id).FollowUps; !reflect.DeepEqual(rows, want[1:]) {
		t.Fatalf("during A: %+v", rows)
	}
	for _, msg := range []string{a, third} {
		for op, text := range map[string]string{"edit": "stale", "remove": ""} {
			if r := c.request("session/"+op+"_follow_up", patch(msg, text)); r.Error == nil || r.Error.Code != notFound {
				t.Fatalf("%s %s: %+v", op, msg, r.Error)
			}
		}
	}
	c.call("session/edit_follow_up", patch(b, "final"))
	allow(asked.RequestID)
	c.updateWhere(id, func(u agent.Update) bool { return u.Type == "result" && u.MessageID == b })
	wire.call("session/get", params)
	var sequence []string
	for _, raw := range wire.only("session/update", "prompt_queued", "prompt", "result", "prompt_cancelled") {
		p := parse(t, raw).Params
		sequence = append(sequence, p["type"].(string)+":"+p["message_id"].(string))
		if p["type"] == "prompt" && p["message_id"] == b && p["text"] != "final" {
			t.Fatal(p)
		}
	}
	if !slices.Equal(sequence, []string{"result:" + original, "prompt_queued:" + a, "prompt:" + a, "result:" + a, "prompt_queued:" + b, "prompt:" + b, "result:" + b}) {
		t.Fatal(sequence)
	}
	snap = readQueues(t, c, id)
	if len(snap.FollowUps) != 0 {
		t.Fatal(snap.FollowUps)
	}
	var prompts []string
	for _, u := range snap.History {
		if u.Type == "prompt" {
			prompts = append(prompts, u.MessageID)
		}
	}
	if !slices.Equal(prompts, []string{original, a, b}) {
		t.Fatal(prompts)
	}
	if r := c.request("session/queue_follow_up", map[string]string{"session_id": id, "text": "late"}); r.Error == nil || r.Error.Message != "session is not working" {
		t.Fatalf("queue after last turn: %+v", r.Error)
	}
}

func checkFollowUpImages(t *testing.T, c *client, st *store.Store, id string) {
	t.Helper()
	params := map[string]string{"session_id": id}
	sendUserPrompt(t, c, id, "approve Read {}")
	gate := c.update(id, "approval")
	a := queueLater(t, c, id, "images", pngBase64(16))
	queueLater(t, c, id, "approve Read {}", pngBase64(17))
	rows := readQueues(t, c, id).FollowUps
	x, y := rows[0].Images[0], rows[1].Images[0]
	image := func(key string) message {
		return c.request("session/image", map[string]string{"session_id": id, "image_id": key})
	}
	if im, err := st.Image(id, x); err != nil || im != nil || image(x).Error != nil {
		t.Fatalf("pending image storage: %+v %v", im, err)
	}
	edit := func(rem, add []string) message {
		return c.request("session/edit_follow_up", map[string]any{"session_id": id, "message_id": a, "text": "", "remove_image_ids": rem, "images": add})
	}
	for _, r := range []message{edit([]string{y}, nil), edit([]string{x}, nil), edit(nil, []string{pngBase64(maxImageBytes)})} {
		if r.Error == nil {
			t.Fatal("invalid edit accepted")
		}
	}
	if now := readQueues(t, c, id).FollowUps; !reflect.DeepEqual(rows, now) {
		t.Fatalf("failed edits changed rows: %+v", now)
	}
	if r := edit([]string{x}, []string{pngBase64(32)}); r.Error != nil {
		t.Fatal(r.Error)
	}
	z := readQueues(t, c, id).FollowUps[0].Images[0]
	if image(x).Error == nil || image(z).Error != nil {
		t.Fatal("replaced image lifetime")
	}
	third := queueLater(t, c, id, "", pngBase64(48))
	last := readQueues(t, c, id).FollowUps[2].Images[0]
	c.call("session/remove_follow_up", map[string]string{"session_id": id, "message_id": third})
	if image(last).Error == nil {
		t.Fatal("removed image survived")
	}
	stopID := queueLater(t, c, id, "", pngBase64(64))
	stopImage := readQueues(t, c, id).FollowUps[2].Images[0]
	c.call("session/approve", map[string]any{"session_id": id, "request_id": gate.RequestID, "response": map[string]string{"behavior": "allow"}})
	u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "prompt" && u.MessageID == a })
	if !slices.Equal(imageIDs(u.Images), []string{z}) {
		t.Fatal(u)
	}
	if im, err := st.Image(id, z); err != nil || im == nil || image(z).Error != nil {
		t.Fatal("handoff did not store image")
	}
	c.update(id, "approval")
	c.call("session/interrupt", params)
	if image(stopImage).Error == nil {
		t.Fatalf("Stop retained %s", stopID)
	}
	c.forget(id)
}

func TestFollowUpHandoffFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	s := fakeServer(t, st, 0)
	c := connect(t, s)
	id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "approve Read {}", nil)
	gate := c.update(id, "approval")
	a := queueLater(t, c, id, "", pngBase64(16))
	b := queueLater(t, c, id, "not retried")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`CREATE TRIGGER refuse BEFORE INSERT ON images BEGIN SELECT RAISE(ABORT,'image refused'); END`); err != nil {
		t.Fatal(err)
	}
	before := readQueues(t, c, id)
	refusal := c.request("session/stop_and_send", map[string]any{"session_id": id, "images": []string{pngBase64(16)}})
	if refusal.Error == nil || !strings.Contains(refusal.Error.Message, "image refused") || listed(t, c, id).Paused || !reflect.DeepEqual(readQueues(t, c, id), before) {
		t.Fatalf("failed preflight disturbed work: %+v", refusal)
	}
	wire := newTape(t, s)
	c.call("session/approve", map[string]any{"session_id": id, "request_id": gate.RequestID, "response": map[string]string{"behavior": "allow"}})
	p := wire.await("session/follow_ups", id, func(p map[string]any) bool { return p["error"] != nil })
	if !strings.Contains(p["error"].(string), "image refused") || len(p["follow_ups"].([]any)) != 0 {
		t.Fatal(p)
	}
	snap := readQueues(t, c, id)
	if len(snap.FollowUps) != 0 || len(snap.Queued) != 0 {
		t.Fatal(snap)
	}
	for _, u := range c.updates(id) {
		if u.MessageID == a || u.MessageID == b {
			t.Fatalf("failed handoff announced: %+v", u)
		}
	}
}
