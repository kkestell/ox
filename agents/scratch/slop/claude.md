# Slop hunt: internal/claude, internal/process, internal/agent

Read in full: every `.go` file in `internal/claude` (agent, approval, ask, claude, configure, instructions, messages, park, plugin, prompt and their five test files), `internal/process`, `internal/agent`, plus the callers needed to judge each claim (`internal/server/session.go`, `internal/store/store.go`, `internal/ur/agent.go`, `internal/ur/engine/instructions.go`, `docs/harnesses/claude-code.md`, `docs/protocol.md`).

Finding count: 14.

---

## SLOP-CL-1

- **Kind:** dead code (struct fields decoded and never read)
- **File:line:** `internal/claude/approval.go:205-213`
- **Claim:** `validApprovalResponse` decodes `Message`, `Interrupt`, and `ToolUseID` from the client's approval response and never reads any of them; only `Behavior`, `UpdatedInput`, and `UpdatedPermissions` decide the answer.

Proof:

```
$ rg -n 'response\.(Message|Interrupt|ToolUseID)|\bInterrupt\b|ToolUseID:' internal/claude/*.go
internal/claude/approval.go:211:		Interrupt          bool            `json:"interrupt"`
internal/claude/agent.go:270:			a.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: use.ID, ToolName: use.Name, Input: use.Input})
internal/claude/agent.go:286:		a.publish(agent.Update{Type: agent.UpdateToolResult, ToolUseID: r.ToolUseID, Result: &agent.Result{Text: r.Text, IsError: r.IsError}, Images: r.Images})
internal/claude/messages.go:125:		result := toolResult{ToolUseID: b.ToolUseID, IsError: b.IsError}
```

The only `Interrupt` in the file is the field declaration, and `response.Message` / `response.ToolUseID` have no matches anywhere.

```go
var response struct {
    Behavior           string          `json:"behavior"`
    UpdatedInput       json.RawMessage `json:"updatedInput"`
    UpdatedPermissions json.RawMessage `json:"updatedPermissions"`
    Message            string          `json:"message"`     // never read
    Interrupt          bool            `json:"interrupt"`   // never read
    ToolUseID          string          `json:"toolUseID"`   // never read
}
```

- **Estimated lines removable:** 3

---

## SLOP-CL-2

- **Kind:** hollow test (assertion restates the implementation)
- **File:line:** `internal/claude/approval_test.go:183-186`
- **Claim:** `TestAutoApproval` builds its expected `updatedInput` by applying the same "not an object becomes `{}`" rule as `allow`, so the case `{"tool_name":"Example","input":"not an object"}` passes whatever that rule becomes.

Proof — the test:

```go
json.Unmarshal([]byte(request), &call)
if call.Input[0] != '{' {
    call.Input = json.RawMessage("{}")
}
...
if wire.Response.RequestID != "auto" || wire.Response.Response.Behavior != "allow" || !bytes.Equal(wire.Response.Response.UpdatedInput, call.Input) {
```

— and the code it mirrors, `internal/claude/approval.go:64-68`:

```go
func (a *Agent) allow(requestID string, input json.RawMessage) {
	if len(input) == 0 || input[0] != '{' {
		input = json.RawMessage("{}")
	}
```

The assertion compares the code's output with a copy of the code, not with the `"{}"` the request is meant to produce.

- **Estimated lines removable:** 3 (replace with the literal `json.RawMessage("{}")` expected for that one request)

---

## SLOP-CL-3

- **Kind:** hollow test (value threaded through a path that ignores it)
- **File:line:** `internal/claude/park_test.go:26-38`
- **Claim:** Thirteen lines parse `initializeRequest` to recover a Stop hook's `callback_id` and put it in the request, but the agent never decodes `callback_id`; the id can be anything, as the same file's other two helpers hard-code `"stop"`.

Proof:

```
$ rg -n 'callback_id|hook_callback|hookCallbackIds' --glob '*.go' .
./internal/claude/agent.go:104:const initializeRequest = `{"subtype":"initialize","hooks":{"Stop":[{"hookCallbackIds":["stop"]}]}}`
./internal/claude/approval.go:21:	if json.Unmarshal(request, &control) == nil && control.Subtype == "hook_callback" {
./internal/claude/park_test.go:29:				HookCallbackIDs []string `json:"hookCallbackIds"`
./internal/claude/park_test.go:38:		output(t, a, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"`+callbackID+`","input":{"hook_event_name":"Stop","session_crons":`+crons+`}}}`)
./internal/claude/park_test.go:58:		output(t, a, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"stop","input":{"hook_event_name":"Stop","session_crons":`+crons+`}}}`)
./internal/claude/park_test.go:127:	output(t, scheduled, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"stop","input":{"hook_event_name":"Stop","session_crons":[]}}}`)
```

`approval.go:15-23` parses only `subtype` and `input.session_crons`; the test's extracted `callbackID` changes no behavior (`park_test.go:58` proves it by using a fixed string).

- **Estimated lines removable:** 9

---

## SLOP-CL-4

- **Kind:** duplication (one payload parsed twice in one function, a third time later)
- **File:line:** `internal/claude/approval.go:15-37`, `internal/claude/approval.go:138-141`
- **Claim:** A `can_use_tool` control request is unmarshalled once to read `subtype`, again into a second struct for the tool, and a third time when the judgment returns; the second decode's error is discarded, so a request that fails it falls to the `default` branch and is allowed.

Proof:

```
$ rg -n 'json.Unmarshal\(request|json.Unmarshal\(p.request' internal/claude
internal/claude/approval.go:21:	if json.Unmarshal(request, &control) == nil && control.Subtype == "hook_callback" {
internal/claude/approval.go:37:	json.Unmarshal(request, &tool)
internal/claude/approval.go:141:		json.Unmarshal(p.request, &tool)
```

Both structs name the same `input` key (`control.Input.SessionCrons` and `tool.Input`), so one struct with `SessionCrons`, `ToolName`, `Input`, `RequiresUserInteraction`, and `ToolUseID` decodes all of it once.

- **Estimated lines removable:** 10

---

## SLOP-CL-5

- **Kind:** defensive code for an impossible state
- **File:line:** `internal/claude/prompt.go:174`
- **Claim:** `waiting` throws away `First`'s `ok` and then adds `id != ""`, a guard that can never decide anything: Claude never reports an empty `command_uuid`, and the queue check would cover it if `ok` were used.

Proof:

```
$ rg -n 'First\(\)' internal/claude
internal/claude/prompt.go:94:	next, ok := a.tracker.First()
internal/claude/prompt.go:120:		first, _ := a.tracker.First()
internal/claude/prompt.go:174:	if first, _ := a.tracker.First(); ok && id != "" && id == first.MessageID {

$ rg -n 'id != ""' internal/claude
internal/claude/prompt.go:174:	if first, _ := a.tracker.First(); ok && id != "" && id == first.MessageID {
```

```go
func (a *Agent) waiting(id string) *prompting {
	p, ok := a.phase.(*prompting)
	if first, _ := a.tracker.First(); ok && id != "" && id == first.MessageID {
		return p
	}
	return nil
}
```

Claude's `command_lifecycle` carries the uuid of the user entry (`docs/harnesses/claude-code.md:451`, and `:80`: "`command_lifecycle` `started`, whose `command_uuid` is the uuid of an `isMeta` user entry"). With `first, ok := a.tracker.First()`, the `id != ""` term is unreachable as a decider.

- **Estimated lines removable:** 2

---

## SLOP-CL-6

- **Kind:** inconsistent names (one concept, two meanings of `stop`)
- **File:line:** `internal/claude/prompt.go:145-151` vs `internal/claude/agent.go:434`
- **Claim:** A `stop` is an interrupt waiting for its turn to end, while `Stop()` ends the whole agent, and `stops`/`settleStops`/`park`/`exited` all read "stop" differently.

Proof:

```go
// internal/claude/prompt.go:145
// stop is an interrupt waiting for the turn it stopped to end. target is the
// input written and untaken when it was sent: Claude can take that input
// after the interrupt only to stop it, which ends nothing.
type stop struct {
	done   func(error)
	target string
}
```

```go
// internal/claude/agent.go:432
// Stop asks Claude to exit and ends the agent at once. The process exits,
// or is killed, in the background.
func (a *Agent) Stop() {
```

`Stop` is also the name of the hook this package counts schedules with (`initializeRequest`'s `"Stop"`, `stopHook`), a third meaning on the same word.

- **Estimated lines removable:** 0 (a rename of `stop`/`stops`/`settleStops`, e.g. to `interrupt`)

---

## SLOP-CL-7

- **Kind:** duplication (the same seven-case phase enumeration twice)
- **File:line:** `internal/claude/agent.go:449-470`
- **Claim:** `end` switches over every phase twice in a row, the first time only to pick `final.MessageID` and the second only to pick a configuration's callback, with five comment-only cases between them.

Proof:

```go
final := agent.Update{Type: agent.UpdateExited, Error: reason}
switch p := a.phase.(type) {
case *starting, startTimedOut:
    if queued := a.tracker.Queued(); len(queued) > 0 {
        final.MessageID = queued[len(queued)-1].MessageID
    }
case *prompting:
    final.MessageID = p.messageID
case available, *configuring, timedOut, exited:
    // No input names the end.
}
a.tracker.End()
// Ending writes nothing, so a configuration ends here rather than
// through endConfiguration.
switch p := a.phase.(type) {
case *configuring:
    p.done(p.fail(agent.ErrExited))
case timedOut:
    p.done(p.err)
case available, *starting, startTimedOut, *prompting, exited:
    // No configuration waits.
}
```

The message ID can be read before `a.tracker.End()` in the same switch that picks the callback, leaving one enumeration.

- **Estimated lines removable:** 8

---

## SLOP-CL-8

- **Kind:** over-engineering (an option list for one membership test)
- **File:line:** `internal/agent/agent.go:116-118`, `internal/claude/agent.go:147`, `internal/store/store.go:411-430`
- **Claim:** `Options.ToolNames` carries the session's whole distinct tool-name list, the store runs a `SELECT DISTINCT` over its event history for it, and its only user asks whether `"CronCreate"` is in it.

Proof:

```
$ rg -n 'ToolNames' --glob '*.go' .
./internal/store/store.go:411:// ToolNames returns the distinct names of the tool calls the session's events
./internal/store/store.go:413:func (s *Store) ToolNames(sessionID string) ([]string, error) {
./internal/agent/agent.go:116:	// ToolNames are the names of the tool calls the session's history
./internal/agent/agent.go:118:	ToolNames []string
./internal/claude/agent.go:147:		mayHaveSchedules: options.Resume != "" && slices.Contains(options.ToolNames, "CronCreate"),
./internal/server/session.go:318:	toolNames, err := sess.server.store.ToolNames(sess.id)
./internal/server/session.go:326:		ToolNames: toolNames,
./internal/claude/park_test.go:98:			Resume: "conversation", ToolNames: toolNames,
./internal/server/methods_test.go:2463:func TestStartPassesRecordedToolNames(t *testing.T) {
./internal/server/methods_test.go:2484:		started <- o.ToolNames
```

One boolean (`Scheduled bool` or `CronCreated bool`) carries the only fact any harness reads; the SQL becomes `SELECT EXISTS(... '$.tool_name' = 'CronCreate' ...)`.

- **Estimated lines removable:** ~15 (the field and its comment, the query loop, and the server plumbing)

---

## SLOP-CL-9

- **Kind:** duplication (the same agent logic written in both harnesses)
- **File:line:** `internal/claude/agent.go:339-341` vs `internal/ur/agent.go:233-235`; `internal/claude/approval.go:191-203` vs `internal/ur/agent.go:343-348`; `internal/claude/approval.go:151-153` vs `internal/ur/agent.go:262-265`
- **Claim:** Both harnesses write the same snapshot, the same approval-withdrawal loop, and the same approval-response rule letter for letter.

Proof:

```
claude/agent.go:339  func (a *Agent) Snapshot() agent.Snapshot {
claude/agent.go:340      return agent.Snapshot{State: a.tracker.State(), Approvals: append([]agent.Approval{}, a.approvals...), Queued: a.tracker.Queued()}
ur/agent.go:233      func (a *Agent) Snapshot() agent.Snapshot {
ur/agent.go:234          return agent.Snapshot{State: a.tracker.State(), Approvals: append([]agent.Approval{}, a.approvals...), Queued: a.tracker.Queued()}
```

```go
// claude/approval.go:191
func (a *Agent) withdrawApprovals() {
	...
	approvals := a.approvals
	a.approvals = nil
	for _, p := range approvals {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: p.RequestID})
	}
}
```

```go
// ur/agent.go:343
	for _, approval := range a.approvals {
		a.publish(agent.Update{Type: agent.UpdateApprovalCancelled, RequestID: approval.RequestID})
	}
```

```go
// claude/approval.go:152 and ur/agent.go:263
return errors.New("response must be an allow or deny permission response")
```

`Snapshot` and the withdrawal loop depend only on `Tracker` and `[]agent.Approval`, so they belong beside them in `internal/agent`; the response rule is one function the harnesses share.

- **Estimated lines removable:** 12

---

## SLOP-CL-10

- **Kind:** duplication (the same instruction written into two harness prompts)
- **File:line:** `internal/claude/claude.go:28-31` vs `internal/ur/engine/instructions.go:26-29`
- **Claim:** The sentence defining "another session" and naming `list_sessions`/`send_message` is written twice, right beside `agent.Sessions`, which owns the rest of the same rule.

Proof:

```go
// internal/claude/claude.go:28
"\"Another session\" or \"the other agent\" means another Ox session. " +
"Find them with `list_sessions` and message them with `send_message`, both from the `ox` MCP server. " +
"Use no other messaging tool. " +
"To hand work to another agent, start a child session with `create_session` from the same server.\n\n" +
agent.Sessions
```

```go
// internal/ur/engine/instructions.go:27
"\"Another session\" or \"the other agent\" means another Ox session. " +
"Find them with `list_sessions` and message them with `send_message`. " +
"To hand work to another agent, start a child session with `create_session`.\n\n" +
agent.Sessions + "\n\n")
```

The text differs only by the MCP-server clause, so one shared constant in `internal/agent` would make the two harnesses differ only where they must.

- **Estimated lines removable:** 6

---

## SLOP-CL-11

- **Kind:** duplication (comments restating a rule who owns it elsewhere, three and two times over)
- **File:line:** `internal/claude/agent.go:128-129`, `internal/claude/approval.go:69-70`, `internal/claude/prompt.go:91-92`; `internal/claude/claude.go:64-66`, `internal/claude/configure.go:25-26`
- **Claim:** The "a failed write means Claude is exiting" rule is written three times, and the "Claude runs in its own manual mode and the agent applies Ox's permission mode" rule twice, though `docs/protocol.md` owns the second.

Proof:

```
$ rg -n 'A failed write means Claude|runs in its own manual mode|applies Ox.s permission mode' internal/claude internal/ur docs
internal/claude/prompt.go:91:// writeNext writes the first untaken input. A failed write means Claude is
docs/protocol.md:719:command or publishes its approval. Claude always runs in its own manual mode,
internal/claude/agent.go:128:	// A failed write means Claude has exited or is exiting; its exit ends
internal/claude/approval.go:69:	// A failed write means Claude has exited or is exiting; its exit ends the
internal/claude/claude.go:64:	// Claude always runs in its own manual mode, which the flag holds over
internal/claude/claude.go:65:	// the user's defaultMode, and the agent applies Ox's permission mode to
internal/claude/configure_test.go:329:// Claude always runs in its own manual mode, so a permission mode change is
internal/claude/configure.go:25:	// Claude always runs in its own manual mode, and the agent applies Ox's
```

- **Estimated lines removable:** 8

---

## SLOP-CL-12

- **Kind:** hollow assertion (a test condition that can never be true)
- **File:line:** `internal/agent/tracker_test.go:53`
- **Claim:** `tr.Queued() == nil` cannot fail: `Queued` returns `append([]Input{}, t.queued...)`, which is a non-nil empty slice even when nothing is queued, so the clause is dead and the message's "or ... %v" half never reports anything.

Proof:

```go
if tr.State() != StateRunning || len(tr.Queued()) != 0 || tr.Queued() == nil {
    t.Fatalf("a take did not leave the harness running with nothing queued: %s, %v", tr.State(), tr.Queued())
}
```

```go
// internal/agent/tracker.go:48
func (t *Tracker) Queued() []Input {
	return append([]Input{}, t.queued...)
}
```

```
$ go run /tmp/q.go
false 0        # append([]int{}, s...) == nil, for a nil s
false 0        # and for []int{1}[1:]
```

- **Estimated lines removable:** 1 clause

---

## SLOP-CL-13

- **Kind:** over-engineering (a loop that breaks on its first iteration)
- **File:line:** `internal/claude/prompt.go:43-51`
- **Claim:** `checkPrompt` ranges over the fields of the text and breaks immediately, which is a six-line spelling of "look at the first field".

Proof:

```go
func checkPrompt(text string) error {
	for first := range strings.FieldsSeq(text) {
		if first == "/model" || first == "/effort" {
			return errors.New("change the model and effort in the session's settings")
		}
		break
	}
	return nil
}
```

`fields := strings.FieldsSeq(text); first, ok := next(fields)` — or `strings.Cut`-style — says it in two lines. The same immediate-break range appears once only:

```
$ rg -n 'for first := range' --glob '*.go' .
./internal/claude/prompt.go:44:	for first := range strings.FieldsSeq(text) {
```

- **Estimated lines removable:** 4

---

## SLOP-CL-14

- **Kind:** duplication (one exit reason assembled three ways)
- **File:line:** `internal/claude/agent.go:388-423`
- **Claim:** `exit` builds "the reason Claude exited" three times, each joining the same parts (Claude's last failure output, its stderr, its exit error) with a different amount of care.

Proof:

```go
case *starting:
    reason := p.reason
    if reason == "" {
        reason = exit.Stderr
    }
    if reason == "" {
        reason = exitReason(exit)
    }
    a.startFailed(p, reason)
case startTimedOut:
    reason := "no startup response within one minute"
    if p.start.reason != "" {
        reason += "\n" + p.start.reason
    }
    if exit.Stderr != "" {
        reason += "\n" + exit.Stderr
    }
    a.startFailed(p.start, reason)
...
default:
    reason := exitReason(exit)
    if a.plainText != "" {
        reason += "\n" + a.plainText
    }
    if exit.Stderr != "" {
        reason += "\n" + exit.Stderr
    }
    a.end(reason)
```

The `startTimedOut` branch also drops `exit.Err`: a start that times out on a missing executable reports only the limit and stderr, while every other branch names the exit error. One `join(nonEmpty...)` used by all three branches replaces the three compositions.

- **Estimated lines removable:** 8

---

## Checked and rejected

- `internal/process` and `internal/agent` dead code: `deadcode -test ./internal/claude/... ./internal/process/... ./internal/agent/...` reports no unreachable functions in these three packages (it reports `autocheck.Verdict.String`, `autocheck.PromptVersion`, `autocheck.ActionText`, and `children.KillAll`, all outside this area).
- `agent.go`'s `case startupTimeout` phase check (`agent.go:175`) and `Handle`'s plain-text phase check (`agent.go:162`): a start that answers `initialize` in time still receives its timer, so both guards are reached.
- `approval.go:65`'s `input[0] != '{'` fallback: reached by `TestAutoApproval`'s `"input":"not an object"`, so a real caller violates it.
- `process.Terminate`'s `os.ErrProcessDone` case: reached by `Stop` after a process that has already exited.
