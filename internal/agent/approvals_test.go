package agent

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
)

// Withdrawing a judgment cancels its model request and drops the answer that
// arrives after.
func TestApprovalsDropAWithdrawnJudgment(t *testing.T) {
	tr, updates := tracked()
	events := make(chan Event)
	approvals := NewApprovals(tr, events, make(chan struct{}))
	cancelled := make(chan struct{})
	approvals.Judge(Approval{RequestID: "r", Request: json.RawMessage(`{}`)}, func() { t.Error("a withdrawn call was allowed") }, func(ctx context.Context) (bool, error) {
		<-ctx.Done()
		close(cancelled)
		return true, nil
	})
	if ids := approvals.Withdraw(); !slices.Equal(ids, []string{"r"}) {
		t.Fatalf("withdrew %q", ids)
	}
	<-cancelled
	if err := approvals.Judged((<-events).(Judged)); err != nil || !approvals.Empty() {
		t.Fatalf("a late answer was kept: %v, %+v", err, approvals.Pending())
	}
	expect(t, updates)
}
