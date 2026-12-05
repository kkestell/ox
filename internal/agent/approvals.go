package agent

import (
	"context"
	"encoding/json"
	"slices"
)

// Approvals is a harness's calls waiting on the user, and those waiting on a
// decision model, which go to the user unless the model clears them. It
// publishes their updates through its tracker. The session goroutine makes
// every call; a judgment's goroutine only runs the model and delivers Judged
// through the harness's events.
type Approvals struct {
	tracker *Tracker
	events  chan<- Event
	done    <-chan struct{}
	pending []Approval // waiting on the user, in arrival order
	judging []judgment // waiting on the decision model, none also pending
}

// judgment is a call the decision model is judging. allow answers the call
// allow; canceling ends the model request.
type judgment struct {
	Approval
	allow  func()
	cancel context.CancelFunc
}

// Judged is the decision model's answer about the call RequestID: whether it
// runs, or the error that kept the model from answering. The harness passes it
// to Approvals.Judged.
type Judged struct {
	requestID string
	runs      bool
	err       error
}

// NewApprovals returns no approvals, publishing through tracker. A judgment
// delivers Judged on events until done is closed.
func NewApprovals(tracker *Tracker, events chan<- Event, done <-chan struct{}) *Approvals {
	return &Approvals{tracker: tracker, events: events, done: done}
}

// Pending is a copy of the calls waiting on the user, in arrival order.
func (a *Approvals) Pending() []Approval {
	return append([]Approval{}, a.pending...)
}

// Len is how many calls wait on the user.
func (a *Approvals) Len() int {
	return len(a.pending)
}

// Empty reports that no call waits on the user or the decision model.
func (a *Approvals) Empty() bool {
	return len(a.pending) == 0 && len(a.judging) == 0
}

// Ask publishes a call as an approval for the user and reports
// requires_action.
func (a *Approvals) Ask(requestID string, request json.RawMessage) {
	a.tracker.Report(StateRequiresAction, "")
	a.pending = append(a.pending, Approval{RequestID: requestID, Request: request})
	a.tracker.publish(Update{Type: UpdateApproval, RequestID: requestID, Request: request})
}

// Judge asks the decision model whether the call runs, by calling runs on its
// own goroutine. Judged then calls allow, or asks the user.
func (a *Approvals) Judge(requestID string, request json.RawMessage, allow func(), runs func(context.Context) (bool, error)) {
	ctx, cancel := context.WithCancel(context.Background())
	a.judging = append(a.judging, judgment{Approval{requestID, request}, allow, cancel})
	events, done := a.events, a.done
	go func() {
		ok, err := runs(ctx)
		select {
		case events <- Judged{requestID, ok, err}:
		case <-done:
		}
	}()
}

// Judged allows the call the model cleared and asks the user about any other,
// returning the error that kept the model from answering. A call no longer
// judging was withdrawn, and its answer is dropped.
func (a *Approvals) Judged(j Judged) error {
	i := a.judgment(j.requestID)
	if i < 0 {
		return nil
	}
	p := a.judging[i]
	p.cancel()
	a.judging = slices.Delete(a.judging, i, i+1)
	if j.runs {
		p.allow()
		return nil
	}
	a.Ask(p.RequestID, p.Request)
	return j.err
}

// Answer writes the user's answer to a pending call with write, then
// publishes approval_answered. A call not pending returns ErrApprovalNotFound;
// a failed write returns its error and leaves the call pending.
func (a *Approvals) Answer(requestID string, write func() error) error {
	i := a.approval(requestID)
	if i < 0 {
		return ErrApprovalNotFound
	}
	if err := write(); err != nil {
		return err
	}
	a.pending = slices.Delete(a.pending, i, i+1)
	a.tracker.publish(Update{Type: UpdateApprovalAnswered, RequestID: requestID})
	return nil
}

// Cancel withdraws a call the harness cancelled, whether it waits on the user
// or the decision model. A call already answered is left alone.
func (a *Approvals) Cancel(requestID string) {
	if i := a.judgment(requestID); i >= 0 {
		a.judging[i].cancel()
		a.judging = slices.Delete(a.judging, i, i+1)
		return
	}
	if i := a.approval(requestID); i >= 0 {
		a.pending = slices.Delete(a.pending, i, i+1)
		a.tracker.publish(Update{Type: UpdateApprovalCancelled, RequestID: requestID})
	}
}

// Withdraw withdraws every call, as a turn or the agent ends: it cancels each
// judgment and publishes approval_cancelled for each approval. It returns the
// withdrawn calls' request IDs, judgments first.
func (a *Approvals) Withdraw() []string {
	var ids []string
	for _, j := range a.judging {
		j.cancel()
		ids = append(ids, j.RequestID)
	}
	a.judging = nil
	pending := a.pending
	a.pending = nil
	for _, p := range pending {
		a.tracker.publish(Update{Type: UpdateApprovalCancelled, RequestID: p.RequestID})
		ids = append(ids, p.RequestID)
	}
	return ids
}

func (a *Approvals) approval(requestID string) int {
	return slices.IndexFunc(a.pending, func(p Approval) bool { return p.RequestID == requestID })
}

func (a *Approvals) judgment(requestID string) int {
	return slices.IndexFunc(a.judging, func(j judgment) bool { return j.RequestID == requestID })
}
