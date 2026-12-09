package agent

import (
	"slices"
	"testing"
)

// tracked returns a tracker and the updates it publishes, each as its type,
// message ID, and state, followed by " interrupted" when Interrupted is set.
func tracked() (*Tracker, *[]string) {
	var updates []string
	t := NewTracker(func(u Update) {
		line := u.Type + " " + u.MessageID + " " + u.State
		if u.Interrupted {
			line += " interrupted"
		}
		updates = append(updates, line)
	}, func() { updates = append(updates, "reported idle") })
	return t, &updates
}

func expect(t *testing.T, updates *[]string, want ...string) {
	t.Helper()
	if !slices.Equal(*updates, want) {
		t.Fatalf("published %q, not %q", *updates, want)
	}
	*updates = nil
}

func TestTrackerQueuedInputIsRunning(t *testing.T) {
	tr, updates := tracked()
	tr.Accept(Input{MessageID: "p1"})
	expect(t, updates, "prompt_queued p1 ", "state p1 running")
	tr.Accept(Input{MessageID: "p2"})
	expect(t, updates, "prompt_queued p2 ")

	tr.Report(StateRunning, "")
	tr.Report(StateIdle, "")
	expect(t, updates, "reported idle")
	if tr.State() != StateRunning || tr.Idle() {
		t.Fatalf("an idle report with inputs queued left %s", tr.State())
	}

	if taken := tr.Take(); taken.MessageID != "p1" {
		t.Fatalf("took %s, not the oldest input", taken.MessageID)
	}
	expect(t, updates, "prompt p1 ")
	if first, ok := tr.First(); !ok || first.MessageID != "p2" || tr.Len() != 1 {
		t.Fatalf("after a take, the first input is %+v, %v", first, ok)
	}

	tr.DropFirst()
	expect(t, updates, "prompt_cancelled p2  interrupted")
	if tr.State() != StateRunning || len(tr.Queued()) != 0 || tr.Queued() == nil {
		t.Fatalf("a take did not leave the harness running with nothing queued: %s, %v", tr.State(), tr.Queued())
	}

	tr.Report(StateIdle, "p1")
	expect(t, updates, "reported idle", "state p1 idle")
	if !tr.Idle() {
		t.Fatal("idle is not idle")
	}
}

func TestTrackerDropFrom(t *testing.T) {
	tr, updates := tracked()
	for _, id := range []string{"p1", "p2", "p3"} {
		tr.Accept(Input{MessageID: id})
	}
	*updates = nil
	tr.DropFrom(2)
	expect(t, updates, "prompt_cancelled p3  interrupted")
	if q := tr.Queued(); len(q) != 2 || q[0].MessageID != "p1" || q[1].MessageID != "p2" {
		t.Fatalf("dropping from 2 left %+v", q)
	}
	tr.DropFrom(0)
	expect(t, updates, "prompt_cancelled p1  interrupted", "prompt_cancelled p2  interrupted", "state p2 idle")
	if _, ok := tr.First(); ok {
		t.Fatal("an empty tracker has a first input")
	}
	tr.DropFrom(0)
	expect(t, updates)

	tr.Accept(Input{MessageID: "p4"})
	*updates = nil
	tr.DropFirst()
	expect(t, updates, "prompt_cancelled p4  interrupted", "state p4 idle")
}

func TestTrackerEnd(t *testing.T) {
	tr, updates := tracked()
	for _, id := range []string{"p1", "p2"} {
		tr.Accept(Input{MessageID: id})
	}
	*updates = nil
	if final := tr.End("gone", ""); final.Type != UpdateExited || final.Error != "gone" || final.MessageID != "p2" {
		t.Fatalf("the final update of an end with no turn = %+v, want exited naming p2", final)
	}
	expect(t, updates, "prompt_cancelled p1 ", "prompt_cancelled p2 ")
	if tr.Len() != 0 {
		t.Fatalf("ending left %+v", tr.Queued())
	}

	tr.Accept(Input{MessageID: "p3"})
	if final := tr.End("gone", "p0"); final.MessageID != "p0" {
		t.Fatalf("the final update of an end that cut p0 short names %q", final.MessageID)
	}
}

func TestTrackerReportedState(t *testing.T) {
	tr, updates := tracked()
	tr.Report(StateRunning, "")
	tr.Report(StateRequiresAction, "")
	expect(t, updates, "state  running", "state  requires_action")
	if tr.Idle() {
		t.Fatal("requires_action is idle")
	}

	tr.Accept(Input{MessageID: "p1"})
	expect(t, updates, "prompt_queued p1 ")
	if tr.State() != StateRequiresAction {
		t.Fatalf("an input queued during an approval hid it: %s", tr.State())
	}
}

func TestTrackerBackground(t *testing.T) {
	tr, updates := tracked()
	tr.Report(StateRunning, "")
	*updates = nil
	tr.SetTasks(1)
	expect(t, updates)
	tr.Report(StateIdle, "")
	expect(t, updates, "reported idle", "state  background")
	if !tr.Idle() || tr.Tasks() != 1 {
		t.Fatalf("background is not idle, or lost its task: %d", tr.Tasks())
	}

	tr.Accept(Input{MessageID: "p1"})
	expect(t, updates, "prompt_queued p1 ", "state p1 running")
	tr.DropFrom(0)
	expect(t, updates, "prompt_cancelled p1  interrupted", "state p1 background")

	tr.SetTasks(0)
	expect(t, updates, "state  idle")
	tr.SetTasks(2)
	expect(t, updates, "state  background")
}
