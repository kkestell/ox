# Route a child's replies by who the turn took input from

## Goal

A child reports every turn to its parent today, so a user talking directly to a
child wakes the parent to relay answers it never asked for, and the child is
never unread. Route each child turn's reply by the sources of the inputs the
turn took:

- only Ox sessions (its parent's messages, its own children's reports): the
  reply goes to the parent as a report, as today, and the turn is read as it
  ends;
- only the user: no report; the turn is unread for the user like a top-level
  session's;
- both: the turn is unread for the user, and the parent gets an Ox notice that
  the turn ended, without the reply.

A child can address an update to its own parent with a new `report_to_parent`
tool, which goes through the idle report path. Grandchild-triggered turns keep
reporting, completion is never inferred from text, and pause holds every report
as it does now.

**Source:** section 3 of
`/Users/kyle/.local/share/ox/worktrees/eoHqaaiedje/.agents/audits/astra-orchestration-recommendations.md`,
with the product choices the orchestrating session settled.

## Related code

- `internal/server/session.go:377` — `update`, on the session goroutine, sees
  every taken input (`UpdatePrompt`) and every turn end, sets the notify flag,
  marks a child's turn read as it ends (`:424-435`), then calls `report`.
- `internal/server/session.go:355` — `fromUser`, the one test of a user input.
- `internal/server/session.go:459-515` — `unreadLocked` and `markRead`, which
  treat every child as never unread.
- `internal/server/lifecycle.go:354` — `OnIdle` clears the notify flag for a
  command that ends without a result.
- `internal/server/report.go:28-69` — `report` and `keepReportLocked`, which
  report every result and exit; `:173-202` — the message closing and report
  wrapper the model reads.
- `internal/server/mcp.go:115-140` — `sessionInstructions`; `:172-195` and
  `:353-398` — `notify_user` and `send_message`, the models for the new tool.
- `internal/agent/agent.go:386` — `Report`'s doc comment.
- `internal/agent/tracker.go:79` — `Take`: every harness publishes `prompt` for
  each input it takes, including a steer taken mid-turn (Pi, Claude), so
  sources can be collected from `UpdatePrompt` alone.
- `cmd/ox/web/src/toolInput.ts:59` — icons for Ox tools.
- `internal/server/testdata/fixtures/tools.jsonl`, `harness.jsonl` — golden
  tool list and Ox tool names, rewritten by `go test ./internal/server -run
  Fixtures -update`.

## Decisions

- **A turn** is the span between the events that already clear `notify`:
  `result`, `exited`, `parked`, and `OnIdle`. The sources of every input taken
  in that span decide the turn's audience, never the last sender, a message ID,
  or `notify`.
- **Sources:** an input `fromUser` is the user's; any other (a parent's
  message, children's reports, drop notices) is from Ox sessions.
- **A turn that takes no input** (a harness's own turn, such as Claude reporting
  a background subagent after its result) keeps the audience of the latest turn
  that took input. A user-started background job therefore stays with the user,
  and a parent-started one still reports. The session starts with the parent
  audience; a parked session's first turn always takes input.
- **Types**, in `report.go`, owned by the session goroutine:

  ```go
  // inputSources is who a turn took input from.
  type inputSources struct{ user, sessions bool }

  // audience is who a child's turn's reply is for.
  type audience int

  const (
      audienceParent audience = iota // only Ox sessions' input: Ox reports the reply
      audienceUser                   // only the user's: the reply stays with the child, unread
      audienceShared                 // both: the reply stays unread, and the parent hears the turn ended
  )

  func (in inputSources) audience() audience
  ```

  Session fields beside `notify`: `taken inputSources` (the running turn's) and
  `audience audience` (the latest turn's that took input). One method,
  `endTurn() audience`, folds a nonempty `taken` into `audience`, clears
  `taken`, and returns `audience`.
- **Report text by audience** (one switch in `report`):
  - `audienceUser`: no report for a result or an exit.
  - `audienceParent`: as today.
  - `audienceShared`: an interruption, failure, or exit reports as today; a
    successful result reports `sharedTurnNotice`, `Notice from Ox: This turn
    ended. It also took a prompt from the user, so its reply went to the user
    and is not included here.`
  - Drop notices are unchanged: they concern the parent's own message.
- **Unread:** a turn end is read as it ends only when the session reports to a
  parent and its audience is `audienceParent`. `unreadLocked` and `markRead`
  drop their child exceptions. Quiet turns stay quiet. `notify_user` keeps its
  meaning; a parent-audience child turn is still read as it ends. The web client
  already shows an unread child in the sidebar and as a notice.
- **`report_to_parent`** takes `text`, keeps it as a report from the caller
  through `keepReportLocked` on the caller's goroutine, and returns `Report
  queued for <parent>.` Delivery is the existing idle report path, so a busy or
  paused parent receives it later. Refusals: blank `text` → `text is required`;
  over `reportRunes` characters → `text is longer than 2000 characters` (the
  transcript keeps only a summary of tool arguments, so a cut report could not
  point to the rest); a top-level caller → `only a child session has a parent
  to report to`. It runs without approval. The report text is the child's text
  unchanged; the wrapper says what a report can be.
- **Model-facing text:**
  - `sessionInstructions`, replacing the child sentence: `If you are a child
    session, Ox sends your final reply to your parent when a turn that took
    input only from Ox sessions ends: to answer your parent or ask it something,
    end your turn. When the user prompts you, your reply goes to the user, and
    your parent hears at most that the turn ended; to tell your parent something
    it needs from such a turn, call report_to_parent, which reaches it once it
    is idle.`
  - `messageInput` parent closing: `When your turn ends, Ox sends your final
    reply to <id> unless the user also prompted you during it: put your
    conclusion first, since only its first 2000 characters are sent.`
  - `reportsInput` second sentence: `A report is the final reply of a session's
    turn, an update it sent with report_to_parent, or a notice from Ox, not
    necessarily a finished task.`
  - `notify_user` last sentence: `A child session's turn that took input only
    from Ox sessions is never marked unread; its final reply reaches its
    parent either way.`
- **Web client:** `ReportToParent` gets Lucide's `Reply` icon; its summary is
  its `text` through the existing fallback. No other client change.

## Check your assumptions

None.

## Test plan

Each fake-harness test drives a child turn with the parent's `send_message`
wherever it asserts a report, since a user prompt to a child no longer reports.

- **User-only follow-up** — `TestUnread`, `internal/server/methods_test.go:2932`
  (rename the step "a child's turn for its parent is read as it ends; a user
  prompt to it is unread and reports nothing"): after the existing parent-turn
  assertions, a `session/send` to `kid` yields `session/unread` for `kid` and a
  listed unread; `session/mark_read` clears it with `session/read`; then
  `fromP`'s `send_message` to `kid` yields exactly one report, whose text is the
  reply to that message, so the user's turn never reached the parent.
- **Mixed turn** — new `TestSharedTurnReportsItsEnd` in `report_test.go`. The
  parent's `send_message` `approve Bash {}` reaches approval; a `session/send`
  `short` queues; the approval answer lets the fake take `short` into the same
  turn. The parent takes one report, `sharedTurnNotice`, and the child is
  listed unread. No existing test steers a second sender into one turn.
- **Harness's own turn keeps the audience** — new `TestOwnTurnKeepsAudience` in
  `report_test.go`, with a Claude stand-in that answers each prompt with a
  result, then a second result with no prompt, then idle. A user prompt's two
  results report nothing; a parent's `send_message` then reports exactly its
  two results' texts. Only the Claude stand-in produces a turn without input.
- **One-shot leaf keeps its report** — `TestReportStartsParkedParent` and
  `createFamily` (grandchild-triggered turn reports) stay unchanged.
- **`report_to_parent`** — new `TestReportToParent` in `report_test.go`: after a
  user-only child turn, the child's `report_to_parent` `found it` reaches the
  parent as one report `{From: one, …, Text: "found it"}` inside the wrapper;
  a top-level caller, blank text, and text of 2001 characters are refused with
  their messages. No existing test calls a child-side tool to its parent.
- **Stop and pause** — `TestStopPausesSession` (`report_test.go:131`): after the
  user's `direct prompt`, wait for the child's idle instead of a report; in the
  deferred batch, the user's stopped turn adds no stop notice, so the batch is
  the drop notice alone.
- Switch the trigger to the parent's `send_message` in
  `TestChildMessageToParentRefused`, `TestRunningChildHoldsBackNoSibling`,
  `TestStopRacesNaturalCompletion` (its second, input-less result now also
  covers the carried parent audience), `TestUnrequestedInterruptIsCauseUnknown`,
  `TestChildWaitingOnApprovalHoldsBackNothing`, `TestReportsNeverLabelParent`,
  `TestParentWaitingOnApprovalHoldsReports`, `TestDeletedRunningChildSendsNoReport`,
  `TestUnarchiveDeliversKeptReport`; `lifecycle_test.go:126` and `:158-162`;
  `mcp_test.go:886` and the `idleAfter(kid, …)` step at `:1186`.
- `reportWrapper` (`report_test.go:21`) and tests asserting the message closing
  or the instructions take the new text.
- **Live** — `live_stop_test.go`: start the child turns whose reports it asserts
  (the first Stop and the Pi external abort) with `fromParent`'s `send_message`,
  taking the message ID from the child's `prompt_queued`; the Pi extension
  matches `event.prompt.includes("External abort test:")`, since the prompt is
  wrapped. The two user-started turns whose queued parent message Stop drops
  now yield one report each, the drop notice.
- **Web** — `toolInput.test.ts` icon table gains `["ReportToParent", Reply]`.
- Rewrite `tools.jsonl` and `harness.jsonl` with `-update`.

## Implementation plan

1. `internal/server/report.go`: add `inputSources`, `audience`,
   `inputSources.audience`, and `sharedTurnNotice`. Give `report` an `audience`
   parameter and route by it as Decisions states. Update `messageInput`'s
   closing and `reportsInput`'s wrapper.
2. `internal/server/session.go`: add `taken` and `audience` beside `notify`,
   and `endTurn`. In `update`, record `UpdatePrompt`'s source in `taken`; call
   `endTurn` on `result`, `exited`, and `parked`; mark the turn read as it ends
   only for a parent audience in a session with a parent; pass the audience to
   `report`. Remove the child exceptions in `unreadLocked` and `markRead` and
   their comments.
3. `internal/server/lifecycle.go:354`: `OnIdle` also calls `endTurn`.
4. `internal/server/mcp.go`: add `report_to_parent` after `send_message` with
   `reportToParent`, posting to the caller's goroutine as `notifyUser` does;
   update `sessionInstructions` and `notify_user`'s description.
5. `internal/agent/agent.go:386`: `Report`'s comment names an update sent with
   `report_to_parent` as a report too.
6. `cmd/ox/web/src/toolInput.ts`: import `Reply` and map `ReportToParent` to
   it. Add a `mcp__ox__report_to_parent` call to
   `docs/screenshots/parity-tools-ox.json`.
7. Tests and fixtures per the Test plan.

## Documentation updates

- `docs/dev/protocol.md`: Session reports (routing by audience, the shared-turn
  notice, the new wrapper), `session/mark_read` and `session/unread` (a child is
  unread for turns the user prompted), `notify_user`, the `send_message`
  closing, and a `report_to_parent` entry under Tools.
- `docs/dev/architecture.md`: the Unread paragraph and Children and reports
  state that a child's turn is read as it ends only when its reply goes to its
  parent, and that the session goroutine decides a turn's audience from the
  inputs it took.
- `docs/teamwork.md`: the Reports and Talking to a child bullets.
- `docs/interface.md:104`: a child is unread after a turn you prompted.
- `docs/introduction.md:59`: a child's reply to work its parent gave it goes to
  the parent.
