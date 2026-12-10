# Attribute interruptions truthfully and pause a session the user stopped

## Goal

Every interrupted turn is reported as a user Stop today (`internal/server/report.go:33`), including a Pi run that aborted without Ox asking. The instruction not to restart a stopped session is only prose, and nothing enforces it. Scope is section 1 of `/Users/kyle/.local/share/ox/worktrees/eoHqaaiedje/.agents/audits/astra-orchestration-recommendations.md`, with the settled decisions the orchestrating session relayed:

- A turn's end is attributed to the user's Stop only when Ox sent that Stop while the turn ran. Any other interruption is reported as "cause unknown". A turn that finishes on its own during the stop race keeps its own result.
- A Stop that lands on active work pauses the session. While paused, no machine input reaches it: a parent's `send_message` is refused with the reason, and reports and drop notices wait, unread by the model, until the pause ends. The pause lasts through parking and daemon restarts. A direct user prompt or an explicit Resume of this session ends it. A Stop of an idle or parked session changes nothing.
- Parents get no interrupt or resume tool.

Out of scope: assignments, grouped waiting, durable report delivery, and the shell.

## Related code

- `internal/server/session.go:177` `interrupt`: the only caller of `Agent.Interrupt`, reached only from the user's `session/interrupt` (`methods.go:732`).
- `internal/server/session.go:252` `acceptMessage`: the one entry for input from other sessions (`send_message`, a child's first message, report delivery, drop notices).
- `internal/server/session.go:312` `update`: already rewrites results it owns (`Quiet`). This is where `StopRequested` is set.
- `internal/server/session.go:448` `tellDropped`, `report.go:191` `droppedInput`: drop notices and their wording.
- `internal/server/report.go:28` `report`, `:87` `readyLocked`: report text and the delivery gate.
- `internal/server/lifecycle.go:35` `phaseRunning`: holds the stop window, since a stop exists only while an agent runs.
- `internal/agent/agent.go:71` `Interrupt` contract: `done` runs after the stopped turn's updates are published. That makes the window between the call and `done` cover exactly the targeted run.
- `internal/pi/agent.go:577` `settled`: maps any Pi abort to `Interrupted`. This stays as is, because the server now decides attribution.
- `internal/server/methods.go:424` `sessionInfo`, `:806` pin handling: the pattern for a stored per-session flag and its notifications.
- `internal/store/schema.go`, `store.go:298` `flagQuery`: flag tables (`archived`, `pinned`).
- `internal/server/mcp.go:115` `sessionInstructions`, `:181` `send_message` description: prose that currently stands in for enforcement.
- Web: `src/protocol.ts`, `src/store.ts:487` flag notifications, `src/sidebar.ts:120` `SessionAction`/`canUnarchive`, `src/calls.ts:311` `sessionAction`, `src/Composer.tsx`, `src/SessionDetail.tsx`.
- Stand-in oxd: `scripts/screenshots.py` (`listing`, `reset`, `flag`, `session/send`, `session/interrupt`).

## Decisions

- **The stop window is the run identity.** `phaseRunning.stops` counts interrupts whose `done` has not run. `interrupt` increments it and wraps `done` to decrement it. `update` marks a `result` published while `stops > 0` with `StopRequested`. The `Interrupt` contract guarantees that the only result in that window is the targeted run's end, so a later run is never attributed to an earlier Stop, and no message IDs need tracking. A Stop that finds the turn already ended reaches an idle agent, opens no window, and attributes nothing.
- **Request and end are separate facts on the result.** The harness's `Interrupted` stays the observed end. The new oxd-set `Result.StopRequested` (`stop_requested`) records that the user's Stop of that run was pending. Both are stored in history, so `read_session` and a delayed report describe that run and not the session's current state. Report text:
  - `Interrupted` and `StopRequested`: `Notice from Ox: The user stopped this turn.`
  - `Interrupted` only: `Notice from Ox: This turn was interrupted; the cause is unknown.`
  - otherwise: unchanged (the reply, or `Turn failed: …`).

  No report tells the parent what to do next. The pause enforces that, and its refusal states the current state when the parent acts.
- **Pause is one stored flag, `paused`, guarded by `Server.mu` and written only on the session's goroutine** (as `finished` is). It lives on `session`, not in a phase, so parking keeps it. It is stored in a `paused` flag table, so a restart keeps it. `interrupt` sets it when `!sess.free()` before it stops anything: running, waiting on approval, or holding input. `sendPrompt` clears it after a successful delivery. The new `session/resume` clears it. Both pause changes go through one `setPaused`, which stores the flag, broadcasts `session/paused` or `session/resumed`, and on resume calls `familyChangedLocked(sess)`, so reports that waited are delivered then. A store failure is logged and the flag still applies in memory, as `adopt` keeps settings.
- **Every machine wake goes through one of two gates, and both refuse while paused.** `acceptMessage` returns `errPaused` (`the user stopped this session; only the user can resume it, by sending it a prompt or resuming it in Ox`). `readyLocked` reports not ready. These are the only paths from another session or an Ox event into a session's model, so a future command-exit wake that uses either one is covered. `architecture.md` records this rule.
- **Drop notices to a parent become the dropping child's reports.** `tellDropped` appends the notice as a report from the dropping session when the sender is its recipient. It then waits under the same gate and arrives batched with that child's other reports, in place of a separate wake. This is how a paused parent keeps a drop notice without waking. The only other sender is the creator of a top-level session whose first message failed. That case keeps today's direct `acceptMessage`, which a paused creator refuses and logs. The dropped prompt stays in the new session's transcript.
- **Drop wording** is about the dropped message, not the session's future:
  - an interrupt: `Ox dropped your message because the user stopped this session before it took the message. Your message began: …`
  - otherwise: `… because this session's agent exited or failed to start before it took the message. …`

  The "do not restart" sentence is removed. "Or was stopped" is removed from the non-interrupt reason, because it read as a user Stop.
- **Resume in the client** is a notice inside the composer frame, above the input, shown only when the pause can matter: the session is paused and is a child or has children in the listing. It reads `You stopped this session. Other sessions can't start it until you resume it.` and has a `Resume` button. Sending a prompt also resumes. A lone top-level session shows nothing. Nothing else can wake it today, and the notice would only repeat what the Stop did. `sidebar.ts` owns the rule as `pauseShown(listing, session)`, beside `canUnarchive`. `"resume"` joins `SessionAction`, so `sessionAction` sends `session/resume` and a failure shows `Can't Resume Session`.
- **Prose that promised enforcement now describes it.** `sessionInstructions` replaces the interruption paragraph with: `When the user stops a session's work, Ox refuses messages to it until the user resumes it, which only the user can do in Ox. If you need it to continue, ask the user.` The `send_message` description replaces the "do not message" sentence with `A session the user stopped refuses messages until the user resumes it.`

## Check your assumptions

None. The orchestrating session relayed the user's settled decisions (Goal), and Astra's section 1 settles the remaining choices.

## Test plan

Go (`internal/server`, fake harness unless noted):

- `report_test.go` `TestRunningChildHoldsBackNoSibling`: change the `stopped` constant to `Notice from Ox: The user stopped this turn.`
- New `report_test.go` `TestStopPausesSession`. It guards the pause's whole lifecycle, which no existing test reaches because nothing paused before. Using `newReporting`:
  - The user runs child `one` with `wait 60000` and stops it. The client sees `session/paused` for `one`, `workspace/list` lists `"paused": true`, and the stopped result in `one`'s history has `stop_requested`.
  - P's `send_message` to `one` is refused with the `errPaused` text, and no `prompt_queued` appears.
  - Restart: `r.s.Close()`, then `fakeServer(t, r.st, 1)`. `one` is still listed paused, and P's `send_message` is still refused.
  - The user's `session/send` to `one` brings `session/resumed`, and P's next `send_message` is queued.
  - Stopping `one` again while it is idle brings no `session/paused` before the reply. Assert that by reading the notifications that arrive before the response.
  - The user runs P with `wait 60000` and stops it, which pauses P. `one` then finishes a turn, and its report waits. `session/resume` on P brings `session/resumed`, then P's `prompt_queued` carrying `one`'s report. The order of those two notifications shows the report waited.
- New `report_test.go` `TestUnrequestedInterruptIsCauseUnknown`. It guards attribution without a Stop, which needs the new fake input:
  - A child given `abort` reports `Notice from Ox: This turn was interrupted; the cause is unknown.`
  - Its result has no `stop_requested`.
  - It is not paused: P's next `send_message` is queued.
  - Run it after a user Stop of an earlier turn in the same child has completed, so the test also shows that the stop window closed with that earlier run.
- `methods_test.go` `messaging.notified`: expect the notice as a report from B with the new interrupt wording and without the "do not restart" sentence, delivered in the reports wrapper (`reportWrapper`).
- `methods_test.go` `TestExitDropsWaitingMessages`: expect the new non-interrupt wording, delivered as the recipient's reports.
- `mcp_test.go` `TestSessionInstructionsNameOxTools`: keep it passing. Adjust it only if it quotes the replaced paragraph.
- `internal/store/store_test.go`: in `TestPinned`'s workspace round trip, also `SetPaused` one session and read it back paused. Add `paused` to the cascade table list at line 255.
- `live_test.go` `liveInterrupt`: the first stopped result has `StopRequested`, and the session is listed paused afterward. This checks the window against each real harness's interrupt.

Web:

- `store.test.ts` "applies session notifications" case (line 186): `session/paused` then `session/resumed` set and clear `paused`.
- `sidebar.test.ts`: `pauseShown` is true for a paused child and for a paused parent with children, and false for a paused lone top-level session and for an unpaused child.
- `composer.spec.ts`: add a family to the scene, parent `h` "Orchestrator" (idle) with child `i` "Worker" (running), both `accept_prompts`. New test "offers Resume after Stop on a session in a family":
  - Stop on `#i` shows the notice and `Resume`.
  - Clicking `Resume` sends `session/resume {session_id:"i"}`, and the notice disappears.
  - `oxd.notify("session/paused", …)` shows it again. Sending a prompt sends `session/send`, and the notice disappears.

  In the existing "stops a working turn…" test, assert no `Resume` button after Stop on lone session `b`.

Screenshots: new scene `docs/screenshots/paused.json` (base `_base.json`, both platforms, `select` `Sv3kD7mQa2x`, override `{"paused": true}`).

## Implementation plan

1. **Store.**
   - Add `CREATE TABLE IF NOT EXISTS paused (session_id TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE);` to `schema`.
   - Add `Session.Paused`, loaded in `sessionsQuery`/`scanSession` with a `LEFT JOIN paused`.
   - Add `SetPaused(id string, paused bool)` using `flagQuery`.
2. **Agent types** (`internal/agent/agent.go`).
   - Add `Result.StopRequested bool \`json:"stop_requested,omitempty"\``, documented as set by oxd on a result published while the user's Stop of that turn was pending.
   - Document `Interrupted` as the harness's report that the turn ended aborted, whatever the cause.
3. **Fake harness** (`internal/fake/fake.go`): an input `abort` ends its turn with `Result{Text: "Interrupted", IsError: true, Interrupted: true}` without an `Interrupt` call, as Pi does when it aborts on its own. Document it in `Send`'s comment.
4. **Stop window** (`lifecycle.go`, `session.go`).
   - Add `stops int` to `phaseRunning`, documented as interrupts whose turn has not yet ended.
   - In `interrupt`, compute `active := !sess.free()` first. If active, call `sess.setPaused(true)`. Then `r.stops++` and call `r.agent.Interrupt(func(err error) { r.stops--; done(err) })`.
   - In `update`'s `UpdateResult` case, set `StopRequested` on the copied result when the phase is `*phaseRunning` with `stops > 0`. Copy the result once for both `Quiet` and `StopRequested`.
5. **Pause** (`session.go`, `report.go`, `methods.go`).
   - Add `paused bool` to `session` beside `pinned`, guarded by `Server.mu` and written only by `run`. Set it from `record.Paused` in `newSession`.
   - Add `setPaused(paused bool)`: under `s.mu`, return if unchanged; store (log on failure); set; broadcast `session/paused`/`session/resumed` with `session_id`; on resume call `s.familyChangedLocked(sess)`.
   - `sendPrompt` calls `setPaused(false)` after `deliver` succeeds.
   - Add `errPaused` beside `errArchived`. `acceptMessage` returns it first while `sess.paused`.
   - `readyLocked` returns not ready while `sess.paused`, and its comment names the pause.
   - Add `Paused bool \`json:"paused,omitempty"\`` to `sessionInfo` and `infoLocked`.
   - Add `session/resume` to `handle`, with `resumeSession` posting `sess.setPaused(false)` through `onSessionID` and replying empty.
6. **Reports and drop notices** (`report.go`, `session.go`).
   - `report` uses the three texts from Decisions.
   - Factor the report append in `report` into `keepReportLocked(text string)`, which keeps its recipient and `deleting` checks and calls `familyChangedLocked`.
   - `tellDropped`: when `update.From == sess.reportsTo()`, call `keepReportLocked(droppedText(...))`. Otherwise keep the goroutine post of `acceptMessage(droppedInput(...))`.
   - Split `droppedInput` into `droppedText(text string, interrupted bool) string` with the new wording, and `droppedInput`, which wraps that text for the non-recipient sender.
7. **MCP prose** (`mcp.go`): replace the interruption paragraph in `sessionInstructions` and the last sentence of `send_message`'s description with the text in Decisions.
8. **Web protocol and store.**
   - `protocol.ts`: `ListedSession.paused?: boolean`; `"session/resume": [{ session_id: string }, Empty]`; notifications `session/paused` and `session/resumed` in `Notifications` and `knownMethods`.
   - `store.ts`: fold the four flag notifications and the two new ones into one table, method → `[key, enabled]`, keeping the archive read-invalidation.
9. **Web rule and UI.**
   - `sidebar.ts`: add `"resume"` to `SessionAction`, and add `pauseShown(listing, session)`.
   - `SessionDetail.tsx`: compute it with `useOx`, and pass `onResume: () => sessionAction("resume", session)` in the composer target when shown.
   - `Composer.tsx`: render the notice (`role="status"`, the sentence, a `Button` `Resume`) inside `.frame` above `.surface` when `onResume` is set. Style it in `Composer.module.css` from existing tokens, matching the frame's other rows.
10. **Stand-in** (`scripts/screenshots.py`).
    - `reset` reads `paused` from the spec into `live`. `listing` emits `paused` with the other flags.
    - `session/interrupt` sets it, through `flag`, when the state was `running` or `requires_action`.
    - `session/send` clears it after queuing.
    - Add `session/resume`, which clears it.
11. Add the scene `docs/screenshots/paused.json`.
12. Write the tests in the Test plan. Run `make test-go`, the web unit tests, and Playwright. Drive the change with `make run-dev`, and capture `make screenshots ONLY=paused` at desktop and phone widths in both themes.

## Documentation updates

- `docs/dev/protocol.md`:
  - `workspace/list`: add `"paused": true`.
  - `session/send`: a prompt resumes a paused session.
  - `session/interrupt`: a Stop of a running session, one waiting on approval, or one holding input pauses it, and an idle or parked Stop changes nothing.
  - Add a new `session/resume` section beside `session/pin`.
  - Notifications table: add `session/paused` and `session/resumed`.
  - `result` row: add `stop_requested`.
  - `send_message`: add the `errPaused` refusal.
  - Session reports: the three texts, and that reports to a paused session wait until it resumes.
  - Drop notices: a notice to the dropping session's parent is one of its reports, with the new wording; one to any other sender is delivered as today.
- `docs/dev/architecture.md`:
  - State owners table: add `paused` to `Server.mu`'s flags.
  - Under Sessions, add a **Pause** paragraph: the session's goroutine owns the flag, the stop window attributes a result to the user's Stop, and every input from another session or an Ox event passes `acceptMessage` or report delivery, both of which refuse while the session is paused.
