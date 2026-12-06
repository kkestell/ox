package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/store"
)

const titleRunes = 48

// firstLine is the line of a prompt that labels its session, shortened.
func firstLine(text string) string {
	return shorten(leadingLine(text))
}

// leadingLine is text's first line once surrounding space is trimmed.
func leadingLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return line
}

// shorten cuts line to titleRunes, ending it with an ellipsis when it is cut.
func shorten(line string) string {
	if utf8.RuneCountInString(line) <= titleRunes {
		return line
	}
	return cut(line, titleRunes-1)
}

// cleanTitle is the title in a titling model's reply: its first line, without
// enclosing quotes, shortened, or empty when it has none.
func cleanTitle(reply string) string {
	title := leadingLine(reply)
	if len(title) >= 2 && strings.ContainsRune("\"'`", rune(title[0])) && title[len(title)-1] == title[0] {
		title = title[1 : len(title)-1]
	}
	return shorten(strings.TrimSpace(title))
}

// labelLocked is the session's label: a child's title, or else the title it
// was started with or its generated title, or else the first nonblank first
// line of the prompts the user sent it, or the start of its ID before it has
// one. The caller holds Server.mu.
func (sess *session) labelLocked() string {
	switch {
	case sess.child != nil:
		return sess.child.Title
	case sess.title != "":
		return sess.title
	case sess.firstLine != "":
		return sess.firstLine
	}
	return sess.id[:8]
}

// broadcastLabelLocked tells every client the session's label. The caller
// holds Server.mu.
func (sess *session) broadcastLabelLocked() {
	sess.server.broadcast("session/labeled", struct {
		SessionID string `json:"session_id"`
		Label     string `json:"label"`
	}{sess.id, sess.labelLocked()})
}

// setFirstPrompt labels the session with prompt's first line and, while the
// session has no title and no turn has ended since prompt, holds prompt's
// start to title it from. The caller holds Server.mu or has not published the
// session.
func (sess *session) setFirstPrompt(prompt store.UserPrompt) {
	sess.firstLine = firstLine(prompt.Text)
	if sess.title == "" && sess.firstLine != "" && !prompt.Answered {
		sess.titlePrompt, _ = firstRunes(prompt.Text, titleInputRunes)
	}
}

// labelFrom labels a top-level session with the first prompt the user sent it
// whose first line is not blank, and tells every client. Later prompts, and
// any prompt to a session that already has a title, leave the label as it is.
func (sess *session) labelFrom(prompt string) {
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	if sess.firstLine != "" || sess.title != "" || firstLine(prompt) == "" {
		return
	}
	sess.setFirstPrompt(store.UserPrompt{Text: prompt})
	sess.broadcastLabelLocked()
}

// titleAfter starts titling a session that holds its first prompt from that
// prompt and result, the end of a turn: from the turn's reply too, unless the
// turn failed.
func (sess *session) titleAfter(result agent.Result) {
	if sess.titlePrompt == "" {
		return
	}
	text := "<message>\n" + sess.titlePrompt + "\n</message>"
	if !result.IsError && strings.TrimSpace(result.Text) != "" {
		reply, _ := firstRunes(result.Text, titleInputRunes)
		text += "\n\n<reply>\n" + reply + "\n</reply>"
	}
	sess.titlePrompt = ""
	go sess.generateTitle(text)
}

// titleInstructions is the system prompt the titling model writes a title
// with.
var titleInstructions = fmt.Sprintf("Write a title of at most %d characters for a coding session. "+
	"The user's first message is inside <message> tags, and the agent's reply to it, when there is one, inside <reply> tags. "+
	"The title names what the user asked for. Use the reply only to work out what the message refers to; "+
	"leave out results, answers, commit hashes, and PR numbers the user didn't mention. "+
	"Reply with the title alone, in plain text, without quotes, a label, or a trailing period.", titleTargetRunes)

const (
	// titleTargetRunes is the length the titling model is asked for, below
	// titleRunes because models overshoot a stated length.
	titleTargetRunes = 40
	// titleInputRunes is how much of the first prompt, and of its turn's
	// reply, the titling model reads.
	titleInputRunes = 4000
	// titleLimit is how long titling may take.
	titleLimit = time.Minute
)

// generateTitle asks the titling model for a title from text and hands it to
// the session. It runs on its own goroutine and touches no session state. It
// gives up when the session ends.
func (sess *session) generateTitle(text string) {
	ctx, cancel := context.WithTimeout(sess.ctx, titleLimit)
	defer cancel()
	titling := sess.server.config.Titling
	reply, err := sess.server.ask(ctx, titling.Model, titling.Effort, titleInstructions, text)
	title := cleanTitle(reply)
	switch {
	case err != nil:
	case title == "":
		err = errors.New("empty reply")
	case !sess.post(func() { sess.setTitle(title) }):
		err = errors.New("session ended")
	}
	if err != nil {
		log.Printf("session %s: title: %v", sess.id, err)
	}
}

// setTitle labels the session with its generated title, kept even when
// storing it fails, and tells every client.
func (sess *session) setTitle(title string) {
	if err := sess.server.store.SetTitle(sess.id, title); err != nil {
		log.Printf("session %s: store title: %v", sess.id, err)
	}
	s := sess.server
	s.mu.Lock()
	defer s.mu.Unlock()
	sess.title = title
	sess.broadcastLabelLocked()
}
