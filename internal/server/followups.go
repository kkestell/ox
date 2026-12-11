package server

import (
	"encoding/json"
	"errors"
	"slices"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
)

type followUp struct {
	MessageID string   `json:"message_id"`
	Text      string   `json:"text"`
	Images    []string `json:"images,omitempty"`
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

type followUpPatch struct {
	Text   *string  `json:"text"`
	Remove []string `json:"remove_image_ids"`
	Images []string `json:"images"`
}

func (s *Server) changeFollowUp(reply replyFunc, id, params json.RawMessage, method string) {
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
		if method == "session/edit_follow_up" {
			replyEmpty(reply, id)(sess.editFollowUp(p.MessageID, p.followUpPatch))
			return
		}
		input, err := sess.takeFollowUp(p.MessageID)
		if method == "session/remove_follow_up" || err != nil {
			replyEmpty(reply, id)(err)
			return
		}
		result := struct {
			Text   string   `json:"text"`
			Images [][]byte `json:"images,omitempty"`
		}{Text: input.Text}
		for _, im := range input.Images {
			result.Images = append(result.Images, im.Data)
		}
		reply(jsonrpc.Success(id, result))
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
