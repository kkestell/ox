# Give the session one owner for the input it has accepted

## Goal

The rules for input Ox has accepted and not yet handed to a harness live in one place in `internal/server`, beside the data. The session decides what Ox accepted, owes, and discards. The adapter and `agent.Tracker` stay the authority for uptake, refusal, and interrupt acknowledgement.

The refactor closes one defect. A command launched in an earlier turn finishes, and its completion is cancelled by the user's Stop before the harness takes it. Today `session.update` forgets it, so nothing arrives after Resume. When the work is done, that completion waits for Resume on either side of Stop and reaches the session once, behind the user's resuming prompt or replacement.

**Triage:** `/Users/kyle/.local/share/ox/worktrees/V4LEtuuT57L/.agents/reviews/2026-12-10-refactor-triage.md` (G7, with G4 as its acceptance test). Read-only; that checkout is not changed.

Out of scope: G3 (nested completion audience), approvals, process teardown, file contention, the web client, the public protocol's shape, the `agent.Agent` API, and the adapters.

## Related code

- `internal/server/lifecycle.go:36-58` — `phaseRunning` holds `held`, `followUps`, and `replacement`. `shown` (71), `free` (131), `settle` (181), `release` (213), `dropHeld` (226), `dropReplacement` (237), `fromAgent` (259), `snapshot` (336), `armPark` (357), and `settleEnded` (440) each read their own combination of those fields.
- `internal/server/session.go` — `pausedNotices` (80), `send` (144), `stopAndSend` (191), `interrupt` and `interruptTurn` (227-271), `setPaused`, which flushes `pausedNotices` inline (330-357), `update`'s `prompt_cancelled` branch, which deletes the completion's origin (518-524), `tellDropped` and `acceptNotice` (587-621).
- `internal/server/followups.go:102-135` — the `changeFollowUp` handler edits `r.followUps` directly.
- `internal/server/shell.go` — `shellTurn` (101), `shellSession.origins` (110), `finishProcess` (416-455), `takeShellNotice` (456), `interruptShells` (476), `closeShells` (490-512).
- `internal/agent/tracker.go:101-142` — `DropFirst` and `DropFrom` publish `prompt_cancelled` marked `Interrupted`; `End` publishes it unmarked. A tracker publishes from inside these calls, so a callback that sends input reenters it.
- `internal/claude/prompt.go:118-200` — `Interrupt` drops unwritten input synchronously; Claude's `command_lifecycle: cancelled` drops the written one, before or after the result.
- `internal/pi/agent.go:574-666` — `aborted` drops written input from the abort reply, after the result.
- `internal/ur/agent.go:138-142`, `internal/fake/fake.go:417-424` — Ur drops from an engine event; the fake drops synchronously inside `Interrupt`, before the result.
- `internal/server/report.go:159-167` — `deliverReports` sends child reports through `acceptMessage`. Unchanged.

## Decisions

- **Two scopes, one file.** `internal/server/inputs.go` holds both kinds of daemon-held input and every rule about them. They stay separate values because their lifetimes differ:
  - `runInputs`, a field `inputs` on `phaseRunning`, holds `held`, `followUps`, and `replacement`. It exists only while a process does, so a process's end discards it by construction.
  - `session.owed []agent.Input` replaces `pausedNotices`: the machine notices Ox owes the session and has not handed to its agent, oldest first. It outlives a process and a park.
- **Callers ask questions; they do not read fields.** `runInputs` answers:
  - `queued()` — `held`, then the replacement. `snapshot` appends it to the agent's queue, `shown` shows an idle agent running while it is non-empty, and `sendPrompt`'s busy guard reads it through `snapshot`. Follow-ups are not in it, so they do not block a direct send.
  - `announced(messageID)` — Ox already published `prompt_queued` for this input; `fromAgent` suppresses the adapter's duplicate.
  - `empty()` — nothing is held, reserved, or queued for later. `free`, `armPark`, and `interrupt`'s "nothing to stop" check all use it. `armPark` gains `held`, which it did not read before: a session holding input for a configuration no longer parks.
- **One release order, at one boundary.** `release(r)` in `inputs.go` states the order `settle` applies once no configuration waits: the acknowledged replacement, then `held`, then the oldest follow-up when the agent is idle. `settle` then calls `offerOwed`, for every phase. `setPaused` only flips the flag and no longer sends anything. This keeps the user's prompt or replacement ahead of owed notices, and it means no notice is ever sent from inside an adapter callback.
- **Every notice takes the same path.** `owe(notice)` replaces `acceptNotice`: it appends to `owed`. `offerOwed` hands each owed notice to `acceptMessage` unless the session is paused, and discards the list while `oxd` shuts down. A notice the session cannot accept (archived, deleting, failed start) is logged and discarded once, as today. Shell completions and top-level drop notices both use it.
- **One cancellation rule.** `dropped(update)` in `inputs.go` is the only thing `session.update` calls for `prompt_cancelled`. It deletes the input's images, and then:
  - a shell completion is owed again when the update is marked `Interrupted`, its origin turn is known, and that turn is not the one Stop targeted. Otherwise it is discarded;
  - a message from another session sends its drop notice, as today;
  - anything else, including a reports input and a drop notice, is discarded, as `docs/dev/protocol.md` documents.
- **The decision is bound to the turn Stop targeted.** `interruptShells` sets `stopped` on the `shellTurn` it interrupts. `dropped` reads `stopped` from the completion's origin, never `shells.turn`, so the answer is the same whether the cancellation arrives inside the Stop operation, before the result, after it, or after a later turn has begun. A completion from a command the stopped turn itself launched is discarded, like the completions of the commands Stop terminates.
- **An owed completion is a new input.** `completionInput(c *agent.ShellCompletion)` in `shell.go` builds the input under a new message ID; `finishProcess` and `dropped` both use it. The cancelled update carries the completion, so Ox keeps no copy of what the harness holds. The origin turn moves to the new ID in `shells.origins`, so audience attribution at uptake is unchanged. The cancelled message ID's lifecycle ends at `prompt_cancelled`.
- **Exit discards.** A harness that exits holding a completion cancels it unmarked, and Ox discards it whether or not the session is paused. Notices already in `owed` are untouched by an exit or a park. Archive, delete, and shutdown discard owed shell completions through one method in `inputs.go`, which `closeShells` calls.
- **Stop and exit each have one drop method.** `dropForStop(r)` clears follow-ups and drops `held` marked `Interrupted`; `dropForExit(r)` drops `held`, the replacement with `agent.ErrExited`, and follow-ups. `interruptTurn`, `park`, and `beginDelete` call them. Plain Stop still drops a reserved replacement first, through `dropReplacement`.
- **Follow-up edits go through the session.** The session gains `editFollowUp(messageID, patch)` and `removeFollowUp(messageID)`; the RPC handler maps their not-found result to its existing reply.

## Check your assumptions

None.

## Test plan

- **Earlier-turn completion on both sides of Stop.** `internal/server/shell_test.go::TestShellTurnScope` already launches a command in an earlier turn, stops a later turn, and resumes with a prompt. Run it for three arrivals of that command's completion: after Stop (today's case), before Stop and untaken by the harness, and before Stop while a pending model choice holds it in `held`. In each, the paused snapshot has no `queued` input, the resuming prompt is taken first, and history holds exactly one `prompt` for that process. Add a command the stopped turn launched that exits before Stop: its completion is cancelled and never taken. Keep the existing assertions for the terminated command and the discarded follow-up.
- **Resume without a prompt.** In the same test, one arrival resumes with `session/resume` instead of a prompt: the owed completion starts a turn and is taken once.
- **Cancellation order, exit, and Stop and send.** New `TestStopKeepsEarlierCompletion` in `shell_test.go`, on a scripted Claude child from `claudeReporting` (which takes the child's permission mode, so `shell` runs unasked) with `attachRunning` as its MCP connection. It guards that the decision follows the completion's origin turn and not the order of the harness's callbacks. No existing test can carry it: the fake harness cancels only synchronously and before the result, and the `TestReplacementWaitsForAcknowledgement` script has one turn and no shell. The script takes two prompts in two turns, reads the written completion and the interrupt, then per case emits `command_lifecycle: cancelled` before the aborted result, after it, or exits instead. Cases:
  - cancelled before the result and after it, with the written completion from the earlier turn and a second, unwritten completion from the stopped turn: after the user's next prompt, exactly one completion is taken, for the earlier command, behind that prompt;
  - cancelled after the result, with the written completion from the stopped turn: none is taken;
  - Stop and send instead of Stop: the replacement is taken first, then the earlier completion once;
  - exit instead of acknowledgement: the session parks paused, `session/resume` starts no process, and no completion is queued or taken.
- **Notices keep their documented drop.** New `TestStopDropsUntakenNotice` in `internal/server/methods_test.go`, beside `TestExitDropsWaitingMessages`, whose exiting stand-in it reuses. A creator held at an approval creates a top-level session whose harness exits before taking its first message; the drop notice is queued on the creator and untaken; Stop cancels it and `session/resume` replays nothing. It guards that the new rule owes only shell completions. No existing test reaches a top-level creator's notice.
- **Existing sequences stay as they are.** `TestReplacementWaitsForAcknowledgement`, `TestStopRacesNaturalCompletion`, `TestSharedTurnReportsItsEnd`, `TestShellCompletionAudience`, `TestShellSteerAndReplace`, `TestStopPausesSession`, `TestStopDropsUntakenInputs`, `TestStopDuringConfigurationDropsInputs`, `TestInputsWaitForConfiguration`, `TestFollowUpHandoffFailure`, and `TestShellTeardown` pass unchanged. A changed expectation in any of them is a behavior change and stops the work.
- **Real harnesses.** Add an `earlier completion` pass to `internal/server/live_shell_test.go::TestLiveManagedShell`. Turn one launches a background command gated on a file and ends. Turn two is held at an unanswered `shell` approval. The test releases the command, waits for its completion's `prompt_queued`, and sends `session/interrupt`. It asserts that completion's `prompt_cancelled`, an empty `queued` while paused, then after `session/resume` one `prompt_queued` and one `prompt` for the same process under a new message ID, and exactly one such `prompt` in history. It asserts nothing about what the model wrote.
- **Checks to run.** `make test-go`. Then, with the Makefile's key environment as `make test-live` loads it, `OX_LIVE=1 go test -race -count=1 -run 'TestLiveManagedShell|TestLiveSteering|TestLiveStopContract' -v ./internal/server` on Claude, Pi, and Ur. Do not read, print, or copy `.env` or any credential. If a key, harness, or model is unavailable, stop and report the command and its error.

## Implementation plan

1. **Tests first.** Add the `TestShellTurnScope` arrivals and `TestStopKeepsEarlierCompletion`, and confirm the before-Stop cases fail on the current code for the reason in Goal.
2. **`internal/server/inputs.go`.** Add `runInputs` with `queued`, `announced`, and `empty`; move `replacement`, `send`'s hold branch, `release`, `dropHeld`, `dropReplacement`, `clearFollowUps`, `handOff`, `queueFollowUp`, and the follow-up edit and remove methods here; add `dropForStop`, `dropForExit`, `owe`, `offerOwed`, `dropped`, and the method that discards owed shell completions.
3. **`internal/server/lifecycle.go`.** Replace the three fields on `phaseRunning` with `inputs runInputs`. Have `shown`, `free`, `snapshot`, `fromAgent`, and `armPark` call its methods. Reduce `settle` to: park an exited agent, configure, `release`, then `offerOwed` for any phase. Have `park` and `beginDelete` call `dropForExit`.
4. **`internal/server/session.go`.** Replace `pausedNotices` with `owed`. Remove the flush from `setPaused` and delete `acceptNotice`; `tellDropped` posts `owe`. Replace `update`'s `prompt_cancelled` branch with a call to `dropped`. Have `interruptTurn` call `dropForStop` after `interruptShells`, and `interrupt` use `empty()`.
5. **`internal/server/shell.go`.** Add `stopped` to `shellTurn` and set it in `interruptShells`. Add `completionInput`; `finishProcess` records the origin and calls `owe`. `closeShells` calls the discard method instead of filtering the list itself. Leave `beginShellTurn`, `endShellTurn`, and `takeShellNotice` as they are.
6. **`internal/server/followups.go`.** Keep the wire type, `publishFollowUps`, `workingSession`, and the prompt resolution. The `changeFollowUp` handler calls the session's edit and remove methods.
7. **Remaining tests.** Add `TestStopDropsUntakenNotice` and the live pass, then run the checks in the Test plan.

## Documentation updates

- `docs/dev/architecture.md` — **Input** and **Pause** under Sessions, and the session goroutine's row in State owners: the session owns accepted input not yet handed to its agent and the notices it owes, releases them at one boundary, and owes an earlier turn's completion across Stop.
- `docs/dev/protocol.md` — `session/interrupt`, `session/resume`, and the `shell` tool: an earlier turn's untaken completion is cancelled by Stop and queued again under a new `message_id` once the session resumes; a completion from the stopped turn is not.
- `docs/usage.md` (**Stop the turn**) and `docs/lifecycle.md` (**Shell commands**) — check both against the result. Say in the Stop bullet that an earlier command's result the agent had not taken waits for resume.
- `docs/interface.md`, `docs/teamwork.md`, and `docs/harness-support.md` — check against the result; no change expected.
