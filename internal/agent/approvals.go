package agent

import "slices"

// Approvals holds native harness calls waiting for the user, in arrival order.
type Approvals struct {
	tracker *Tracker
	pending []Approval
}

func NewApprovals(tracker *Tracker) *Approvals { return &Approvals{tracker: tracker} }
func (a *Approvals) Pending() []Approval       { return append([]Approval{}, a.pending...) }
func (a *Approvals) Len() int                  { return len(a.pending) }
func (a *Approvals) Empty() bool               { return len(a.pending) == 0 }
func (a *Approvals) Ask(p Approval) {
	a.tracker.Report(StateRequiresAction, "")
	a.pending = append(a.pending, p)
	a.tracker.publish(Update{Type: UpdateApproval, RequestID: p.RequestID, Request: p.Request})
}
func (a *Approvals) index(id string) int {
	return slices.IndexFunc(a.pending, func(p Approval) bool { return p.RequestID == id })
}
func (a *Approvals) Answer(id string, write func() error) error {
	i := a.index(id)
	if i < 0 {
		return ErrApprovalNotFound
	}
	if err := write(); err != nil {
		return err
	}
	a.pending = slices.Delete(a.pending, i, i+1)
	a.tracker.publish(Update{Type: UpdateApprovalAnswered, RequestID: id})
	return nil
}
func (a *Approvals) Cancel(id string) {
	if i := a.index(id); i >= 0 {
		a.pending = slices.Delete(a.pending, i, i+1)
		a.tracker.publish(Update{Type: UpdateApprovalCancelled, RequestID: id})
	}
}
func (a *Approvals) Withdraw() []string {
	p := a.pending
	a.pending = nil
	var ids []string
	for _, call := range p {
		a.tracker.publish(Update{Type: UpdateApprovalCancelled, RequestID: call.RequestID})
		ids = append(ids, call.RequestID)
	}
	return ids
}
