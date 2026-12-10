package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
)

type followUp struct {
	MessageID string   `json:"message_id"`
	Text      string   `json:"text"`
	Images    []string `json:"images,omitempty"`
}

func (sess *session) followUps() []followUp {
	rows := []followUp{}
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		for _, input := range r.followUps {
			row := followUp{MessageID: input.MessageID, Text: input.Text}
			for _, image := range input.Images {
				row.Images = append(row.Images, image.ID)
			}
			rows = append(rows, row)
		}
	}
	return rows
}

func (sess *session) publishFollowUps(reason string) {
	sess.server.broadcast("session/follow_ups", struct {
		SessionID string     `json:"session_id"`
		FollowUps []followUp `json:"follow_ups"`
		Error     string     `json:"error,omitempty"`
	}{sess.id, sess.followUps(), reason})
}

func (sess *session) workingSession() (*phaseRunning, error) {
	r, ok := sess.life.phase.(*phaseRunning)
	if !ok || sess.paused || r.stop != nil || !working(sess.state) {
		return nil, errors.New("session is not working")
	}
	return r, nil
}

func (sess *session) queueFollowUp(input agent.Input) (string, error) {
	r, err := sess.workingSession()
	if err != nil {
		return "", err
	}
	for i := range input.Images {
		input.Images[i].ID = newID()
	}
	r.followUps = append(r.followUps, input)
	sess.publishFollowUps("")
	return input.MessageID, nil
}

func (sess *session) clearFollowUps(r *phaseRunning) {
	if len(r.followUps) == 0 {
		return
	}
	r.followUps = nil
	sess.publishFollowUps("")
}

func (sess *session) handOff(r *phaseRunning) {
	input := r.followUps[0]
	r.followUps = slices.Delete(r.followUps, 0, 1)
	sess.publishFollowUps("")
	if err := sess.deliver(input); err != nil {
		r.followUps = nil
		reason := fmt.Sprintf("could not deliver follow-up: %v; remaining follow-ups discarded", err)
		log.Printf("session %s: %s", sess.id, reason)
		sess.publishFollowUps(reason)
	}
}

func (sess *session) followUpImage(id string) *agent.Image {
	if r, ok := sess.life.phase.(*phaseRunning); ok {
		for _, input := range r.followUps {
			for i, im := range input.Images {
				if im.ID == id {
					return &input.Images[i]
				}
			}
		}
	}
	return nil
}

type followUpPatch struct {
	Text   *string  `json:"text"`
	Remove []string `json:"remove_image_ids"`
	Images []string `json:"images"`
}

func (s *Server) changeFollowUp(reply replyFunc, id, params json.RawMessage, remove bool) {
	var p struct {
		SessionID string `json:"session_id"`
		MessageID string `json:"message_id"`
		followUpPatch
	}
	if err := json.Unmarshal(params, &p); err != nil || p.SessionID == "" || p.MessageID == "" {
		reply(invalidParams(id, "session_id and message_id are required"))
		return
	}
	s.onSession(reply, id, p.SessionID, func(sess *session) {
		if r, ok := sess.life.phase.(*phaseRunning); ok {
			for i, old := range r.followUps {
				if old.MessageID != p.MessageID {
					continue
				}
				if remove {
					r.followUps = slices.Delete(r.followUps, i, i+1)
				} else {
					updated, err := s.editFollowUp(sess.harness, old, p.followUpPatch)
					if err != nil {
						reply(failure(id, err))
						return
					}
					r.followUps[i] = updated
				}
				sess.publishFollowUps("")
				replyEmpty(reply, id)(nil)
				return
			}
		}
		reply(jsonrpc.Failure(id, notFound, "follow-up is no longer queued"))
	})
}

func (s *Server) editFollowUp(harness string, old agent.Input, p followUpPatch) (agent.Input, error) {
	images := slices.Clone(old.Images)
	for _, id := range p.Remove {
		i := slices.IndexFunc(images, func(im agent.Image) bool { return im.ID == id })
		if i < 0 {
			return agent.Input{}, &codedError{jsonrpc.InvalidParams, "image is not attached to this follow-up"}
		}
		images = slices.Delete(images, i, i+1)
	}
	added, err := decodeImages(p.Images)
	if err != nil {
		return agent.Input{}, &codedError{jsonrpc.InvalidParams, err.Error()}
	}
	for i := range added {
		added[i].ID = newID()
	}
	text := old.Text
	if p.Text != nil {
		text = *p.Text
	}
	return s.resolvePrompt(harness, old.MessageID, text, append(images, added...))
}
