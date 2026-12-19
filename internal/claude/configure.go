package claude

import (
	"fmt"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

type control struct {
	request map[string]any
	apply   func(*agent.Settings)
}

func (c *configuring) fail(err error) error {
	return fmt.Errorf("configure Claude (%s): %w", c.requests[0].request["subtype"], err)
}

// SetPermissionMode takes effect at once: Ox routes each can_use_tool
// request by the mode it holds then.
func (a *Agent) SetPermissionMode(mode agent.PermissionMode) error {
	changed := a.settings
	changed.PermissionMode = mode
	a.configured(changed)
	return nil
}

// SetDirectory takes effect at once: Ox routes each can_use_tool request
// by the directory it holds then.
func (a *Agent) SetDirectory(dir string) { a.directory = dir }

// Configure sends Claude a control request for each changed setting, one at a
// time, each after Claude acknowledges the one before.
func (a *Agent) Configure(change agent.ModelEffort, done func(error)) {
	var requests []control
	if change.Model != a.settings.Model {
		requests = append(requests, control{
			map[string]any{"subtype": "set_model", "model": change.Model},
			func(s *agent.Settings) { s.Model = change.Model },
		})
	}
	if change.Effort != a.settings.Effort {
		requests = append(requests, control{
			map[string]any{"subtype": "apply_flag_settings", "settings": map[string]any{"effortLevel": effortLevel(change.Effort)}},
			func(s *agent.Settings) { s.Effort = change.Effort },
		})
	}
	if len(requests) == 0 {
		done(nil)
		return
	}
	c := &configuring{requests: requests, done: done}
	a.phase = c
	a.sendControl(c)
}

func (a *Agent) sendControl(c *configuring) {
	c.requestID = newUUID()
	if err := a.input.Control(c.requestID, c.requests[0].request); err != nil {
		a.endConfiguration(c.done, c.fail(err))
		return
	}
	a.after(time.Minute, controlTimeout{c.requestID})
}

func (a *Agent) controlResponse(response controlReply) {
	c, ok := a.phase.(*configuring)
	if !ok || response.RequestID != c.requestID {
		return
	}
	if response.Subtype != "success" {
		err := fmt.Errorf("Claude refused control request (%s): %s", response.Subtype, response.Error)
		a.endConfiguration(c.done, c.fail(err))
		return
	}
	settings := a.settings
	c.requests[0].apply(&settings)
	a.configured(settings)
	c.requests = c.requests[1:]
	if len(c.requests) == 0 {
		a.endConfiguration(c.done, nil)
		return
	}
	a.sendControl(c)
}

// controlTimedOut stops the process when a control request goes unanswered:
// Claude may still apply it, so only a new process, started with the
// requested settings, is known to match them. The process's exit ends the
// configuration.
func (a *Agent) controlTimedOut(requestID string) {
	c, ok := a.phase.(*configuring)
	if !ok || requestID != c.requestID {
		return
	}
	a.proc.Terminate(a.killAfter)
	a.phase = timedOut{c.done, c.fail(agent.ErrExited)}
}

// endConfiguration makes the agent ready, which writes any input sent while
// the configuration ran, and reports the outcome.
func (a *Agent) endConfiguration(done func(error), err error) {
	a.ready()
	done(err)
}

// effortLevel is the effortLevel flag setting for effort: null clears it for
// a model that takes none.
func effortLevel(effort string) any {
	if effort == "" {
		return nil
	}
	return effort
}
