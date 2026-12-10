package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
)

// A permission holds the original call while judgment runs or the user decides.
// Its continuation runs on the session goroutine, after removal from permissions.
type toolPermission struct {
	ctx       context.Context
	run       func()
	refuse    func(error)
	cancelled error
	approval  agent.Approval
	asking    bool
	cancel    context.CancelFunc // stops a judgment
	unwatch   func() bool
}

func (s *session) callTool(ctx context.Context, runID string, t tool, raw json.RawMessage, toolUseID string, reply func(string, error)) {
	refuse := func(err error) { reply("", err) }
	shell := t.name == "shell" || t.name == "shell_process"
	var args shellArgs
	if shell {
		var err error
		if args, err = parseShell(t.name, raw); err != nil {
			refuse(err)
			return
		}
	} else if t.permission != autocheck.Approved && (len(raw) == 0 || raw[0] != '{') {
		refuse(errors.New("invalid arguments"))
		return
	}
	if !s.post(func() {
		kind := "tool"
		route := t.permission
		// Session tools can post back to their own caller and wait. Only shell
		// process operations execute inline on the caller's goroutine.
		run := func() { go t.call(s.server, s, raw, reply) }
		turn := s.shells.turn
		if shell {
			kind = "shell"
		} else if route != autocheck.Approved {
			s.server.mu.Lock()
			err := s.server.checkStarterLocked(s)
			s.server.mu.Unlock()
			if err != nil {
				refuse(err)
				return
			}
		}
		if shell || route != autocheck.Approved {
			if err := s.checkToolTurn(ctx, runID, turn, kind); err != nil {
				refuse(err)
				return
			}
		}
		if shell {
			var err error
			route, err = s.shellPermission(args)
			if err != nil {
				refuse(err)
				return
			}
			run = func() { s.executeShell(args, turn, reply) }
		}
		verdict := autocheck.Route(s.settings.PermissionMode, route, s.directory)
		if verdict == autocheck.Run {
			run()
			return
		}
		qualified := "mcp__" + mcpServerName + "__" + t.name
		request, _ := json.Marshal(map[string]any{"tool_name": qualified, "input": raw, "tool_use_id": toolUseID})
		p := &toolPermission{
			ctx: ctx, refuse: refuse, cancelled: errors.New(kind + " call cancelled"),
			approval: agent.Approval{RequestID: "ox-" + newID(), ToolName: qualified, Request: request},
			run: func() {
				if err := s.checkToolTurn(ctx, runID, turn, kind); err != nil {
					refuse(err)
					return
				}
				run()
			},
		}
		s.permissions = append(s.permissions, p)
		p.unwatch = context.AfterFunc(ctx, func() { s.post(func() { s.withdrawPermission(p, ctx.Err()) }) })
		if verdict == autocheck.Ask {
			s.askPermission(p)
		} else {
			s.judgeShell(p, toolUseID, args)
		}
	}) {
		if shell {
			refuse(errShuttingDown)
		} else {
			refuse(errSessionNotFound)
		}
	}
}

func (s *session) checkToolTurn(ctx context.Context, runID string, turn *shellTurn, kind string) error {
	s.server.mu.Lock()
	closed := s.server.closed
	s.server.mu.Unlock()
	r, ok := s.life.phase.(*phaseRunning)
	switch {
	case closed:
		return errShuttingDown
	case !ok || runID != r.runID:
		return fmt.Errorf("%s call does not belong to the running harness", kind)
	case s.paused:
		return errPaused
	case turn == nil || turn != s.shells.turn || turn.ctx.Err() != nil:
		return fmt.Errorf("%s call does not belong to a running turn", kind)
	default:
		return ctx.Err()
	}
}

func (s *session) waitingPermission(id string) *toolPermission {
	for _, p := range s.permissions {
		if p.asking && p.approval.RequestID == id {
			return p
		}
	}
	return nil
}
func (s *session) asksPermission() bool {
	return slices.ContainsFunc(s.permissions, func(p *toolPermission) bool { return p.asking })
}
func (s *session) syncPermissionState() {
	if r, ok := s.life.phase.(*phaseRunning); ok {
		s.showState(r, "")
	}
}
func (s *session) askPermission(p *toolPermission) {
	p.asking = true
	s.syncPermissionState()
	s.update(agent.Update{Type: agent.UpdateApproval, RequestID: p.approval.RequestID, Request: p.approval.Request, Time: time.Now()})
}
func (s *session) removePermission(p *toolPermission, event string) {
	i := slices.Index(s.permissions, p)
	s.permissions = slices.Delete(s.permissions, i, i+1)
	p.unwatch()
	if p.cancel != nil {
		p.cancel()
	}
	if p.asking {
		s.update(agent.Update{Type: event, RequestID: p.approval.RequestID, Time: time.Now()})
		s.syncPermissionState()
	}
}
func (s *session) withdrawPermission(p *toolPermission, err error) {
	if slices.Contains(s.permissions, p) {
		s.removePermission(p, agent.UpdateApprovalCancelled)
		p.refuse(err)
	}
}

// Stop withdraws cards immediately, but the harness decides when to answer
// their calls. At turn end and teardown the replies can go immediately.
func (s *session) withdrawPermissions() func() {
	calls := slices.Clone(s.permissions)
	for _, p := range calls {
		s.removePermission(p, agent.UpdateApprovalCancelled)
	}
	return func() {
		for _, p := range calls {
			p.refuse(p.cancelled)
		}
	}
}
func (s *session) answerPermission(p *toolPermission, response agent.ApprovalResponse) error {
	if err := p.ctx.Err(); err != nil {
		s.withdrawPermission(p, err)
		return agent.ErrApprovalNotFound
	}
	s.removePermission(p, agent.UpdateApprovalAnswered)
	if deny, ok := response.(agent.Deny); ok {
		p.refuse(fmt.Errorf("the user denied this call: %s", deny.Message))
	} else {
		p.run()
	}
	return nil
}
