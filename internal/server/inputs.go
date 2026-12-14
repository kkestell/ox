package server

import (
	"fmt"
	"log"
	"slices"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

// runInputs belong to one harness process. Notices still owed to the session
// live on the session itself so parking does not discard them.
type runInputs struct {
	held        []agent.Input // waiting for model configuration, oldest first
	followUps   []agent.Input // editable user tasks for later turns
	replacement *replacement
}

type replacement struct {
	input agent.Input
	ready bool // this process acknowledged the interrupt
}

func (in *runInputs) queued() []agent.Input {
	if in.replacement == nil {
		return in.held
	}
	return append(slices.Clip(in.held), in.replacement.input)
}

func (in *runInputs) announced(id string) bool {
	return slices.ContainsFunc(in.queued(), func(p agent.Input) bool { return p.MessageID == id })
}

func (in *runInputs) empty() bool {
	return len(in.held) == 0 && len(in.followUps) == 0 && in.replacement == nil
}

// send passes input to the running agent, or holds it while a configuration waits.
func (sess *session) send(input agent.Input) error {
	r := sess.life.phase.(*phaseRunning)
	if !r.waiting() {
		return r.agent.Send(input)
	}
	r.inputs.held = append(r.inputs.held, input)
	sess.announceQueued(input)
	sess.showState(r, input.MessageID)
	return nil
}

func (sess *session) announceQueued(input agent.Input) {
	queued := input.Update(agent.UpdatePromptQueued)
	queued.Time = time.Now()
	sess.update(queued)
}

// stopAndSend reserves input on this process before interrupting anything.
// Its acknowledgement belongs to the user; handoff belongs to settle.
func (sess *session) stopAndSend(input agent.Input) (string, error) {
	r, err := sess.workingSession()
	if err != nil {
		return "", err
	}
	if input.Images, err = sess.storeImages(input.Images); err != nil {
		return "", err
	}
	p := &replacement{input: input}
	r.inputs.replacement = p
	sess.announceQueued(input)
	sess.interruptTurn(r, true, agent.StoppedByUser, func(err error) {
		if r.inputs.replacement != p {
			return
		}
		if err != nil {
			sess.dropReplacement(r, false, err)
			sess.showState(r, input.MessageID)
			return
		}
		p.ready = true
	})
	return input.MessageID, nil
}

// release hands input to this process after configuration, with a replacement
// first. It never hands off an editable follow-up to a busy agent.
func (sess *session) release(r *phaseRunning) {
	in := &r.inputs
	if p := in.replacement; p != nil && p.ready {
		if err := r.agent.Send(p.input); err != nil {
			sess.dropReplacement(r, false, err)
		} else {
			in.replacement = nil
			sess.setPaused(false)
		}
		sess.showState(r, p.input.MessageID)
	}
	for len(in.held) > 0 {
		if err := r.agent.Send(in.held[0]); err != nil {
			log.Printf("session %s: send held input: %v", sess.id, err)
			sess.dropHeld(r, false)
			break
		}
		in.held = in.held[1:]
	}
	if len(in.followUps) > 0 && r.agent.Idle() {
		sess.handOff(r)
	}
}

func (sess *session) cancelInput(input agent.Input, interrupted bool, err error) {
	u := input.Update(agent.UpdatePromptCancelled)
	u.Interrupted = interrupted
	if err != nil {
		u.Error = err.Error()
	}
	u.Time = time.Now()
	sess.update(u)
}

func (sess *session) dropHeld(r *phaseRunning, interrupted bool) {
	held := r.inputs.held
	r.inputs.held = nil
	for _, p := range held {
		sess.cancelInput(p, interrupted, nil)
	}
}

func (sess *session) dropReplacement(r *phaseRunning, interrupted bool, err error) {
	if p := r.inputs.replacement; p != nil {
		r.inputs.replacement = nil
		sess.cancelInput(p.input, interrupted, err)
	}
}

func (sess *session) resume() error {
	if r, ok := sess.life.phase.(*phaseRunning); ok && r.inputs.replacement != nil {
		return agent.ErrBusy
	}
	sess.setPaused(false)
	return nil
}

func (sess *session) cancelReplacement(r *phaseRunning) bool {
	p := r.inputs.replacement
	if p == nil {
		return false
	}
	sess.dropReplacement(r, true, nil)
	sess.showState(r, p.input.MessageID)
	return true
}

func (sess *session) dropForStop(r *phaseRunning) {
	sess.clearFollowUps(r)
	if held := r.inputs.held; len(held) > 0 {
		sess.dropHeld(r, true)
		sess.showState(r, held[len(held)-1].MessageID)
	}
}

func (sess *session) dropForExit(r *phaseRunning) {
	sess.dropHeld(r, false)
	sess.dropReplacement(r, false, agent.ErrExited)
	sess.clearFollowUps(r)
}

// owe only records the obligation: cancellation can arrive inside the
// adapter's call to its tracker. Offer notices after that call returns.
func (sess *session) owe(input agent.Input) { sess.owed = append(sess.owed, input) }

func (sess *session) offerOwed() {
	if len(sess.owed) == 0 {
		return
	}
	sess.server.mu.Lock()
	closed := sess.server.closed
	sess.server.mu.Unlock()
	if closed {
		sess.owed = nil
		return
	}
	if sess.paused {
		return
	}
	notices := sess.owed
	sess.owed = nil
	for _, notice := range notices {
		if err := sess.acceptMessage(notice); err != nil {
			delete(sess.shells.origins, notice.MessageID)
			log.Printf("session %s: deliver notice %s: %v", sess.id, notice.MessageID, err)
		}
	}
}

func (sess *session) discardOwedCompletions() {
	sess.owed = slices.DeleteFunc(sess.owed, func(in agent.Input) bool { return in.ShellCompletion != nil })
}

func (sess *session) dropped(u agent.Update) {
	sess.deleteImages(u.Images)
	if u.ShellCompletion != nil {
		origin := sess.shells.origins[u.MessageID]
		delete(sess.shells.origins, u.MessageID)
		if u.Interrupted && origin != nil && !origin.stopped {
			sess.oweCompletion(u.ShellCompletion, origin)
		}
	} else if u.From != "" {
		sess.tellDropped(u)
	} else if len(u.Reports) > 0 {
		sess.finishReportInput(u.MessageID, u.Interrupted)
	}
}

func (sess *session) followUps() []followUp {
	rows := []followUp{}
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		for _, input := range r.inputs.followUps {
			row := followUp{MessageID: input.MessageID, Text: input.Text}
			for _, image := range input.Images {
				row.Images = append(row.Images, image.ID)
			}
			rows = append(rows, row)
		}
	}
	return rows
}

func (sess *session) queueFollowUp(input agent.Input) (string, error) {
	r, err := sess.workingSession()
	if err != nil {
		return "", err
	}
	for i := range input.Images {
		input.Images[i].ID = newID()
	}
	r.inputs.followUps = append(r.inputs.followUps, input)
	sess.publishFollowUps("")
	return input.MessageID, nil
}

func (sess *session) clearFollowUps(r *phaseRunning) {
	if len(r.inputs.followUps) == 0 {
		return
	}
	r.inputs.followUps = nil
	sess.publishFollowUps("")
}

func (sess *session) handOff(r *phaseRunning) {
	in := &r.inputs
	input := in.followUps[0]
	in.followUps = slices.Delete(in.followUps, 0, 1)
	sess.publishFollowUps("")
	if err := sess.deliver(input, "", nil); err != nil {
		in.followUps = nil
		reason := fmt.Sprintf("could not deliver follow-up: %v; remaining follow-ups discarded", err)
		log.Printf("session %s: %s", sess.id, reason)
		sess.publishFollowUps(reason)
	}
}

func (sess *session) followUpImage(id string) *agent.Image {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		for _, input := range r.inputs.followUps {
			for i, im := range input.Images {
				if im.ID == id {
					return &input.Images[i]
				}
			}
		}
	}
	return nil
}

var errFollowUpGone = &codedError{notFound, "follow-up is no longer queued"}

func (sess *session) findFollowUp(id string) (*runInputs, int) {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		return &r.inputs, slices.IndexFunc(r.inputs.followUps, func(p agent.Input) bool { return p.MessageID == id })
	}
	return nil, -1
}

func (sess *session) removeFollowUp(id string) error {
	in, i := sess.findFollowUp(id)
	if i < 0 {
		return errFollowUpGone
	}
	in.followUps = slices.Delete(in.followUps, i, i+1)
	sess.publishFollowUps("")
	return nil
}

func (sess *session) editFollowUp(id string, patch followUpPatch) error {
	in, i := sess.findFollowUp(id)
	if i < 0 {
		return errFollowUpGone
	}
	updated, err := sess.server.editFollowUp(sess.harness, in.followUps[i], patch)
	if err != nil {
		return err
	}
	in.followUps[i] = updated
	sess.publishFollowUps("")
	return nil
}
