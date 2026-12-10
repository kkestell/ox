# Session input handoff

## Scope and coverage

Reviewed the staged changes for `.agents/plans/2026-12-10-006-session-input-handoff.md`: the new `internal/server/inputs.go`, the reductions in `lifecycle.go`, `session.go`, `followups.go`, and `shell.go`, the unit and live tests, and the user and developer docs. Checked the change against the plan's Decisions and Test plan, the triage it cites (G7 with G4 as acceptance), and the Sessions rules in `docs/dev/architecture.md`. No brief is linked.

Traced every update to `runInputs` and `session.owed`: acceptance, hold for configuration, release in `settle`, Stop, Stop and send, Resume, a resuming prompt, park, harness exit, archive, delete, and shutdown. Traced `prompt_cancelled` from each adapter's drop site (`internal/claude/prompt.go:124,198`, `internal/pi/agent.go:584-604,659`, `internal/ur/agent.go:142`, `internal/fake/fake.go:419`, and `Tracker.End`) into `dropped`.

This review records findings only. Fixes are assigned to the implementing session, so F1 is unfixed and carries the label of the fix it needs.

What the trace confirmed, by the areas asked about:

- **Stop-target cancellation.** `interruptShells` marks the turn before `dropForStop` and before the adapter's `Interrupt`, so the mark is set for held input, for input the adapter drops synchronously, and for a cancellation that arrives after the result or after a later turn began. `dropped` reads the mark from the completion's origin and deletes the origin first, so a repeated cancellation discards. A stopped turn's unfinished commands are suppressed, so the only completions with a stopped origin are ones already at the harness, which the same Stop cancels.
- **Reentrancy.** `dropped` only appends to `owed` and edits `shells.origins`; `tellDropped` posts to the sender. No `Send` runs inside an adapter's tracker call. Every `owe` is followed by a `settle` on the owning goroutine, which offers after `release`, so a resuming prompt or replacement goes first.
- **Exits.** `Tracker.End` cancels unmarked, so `dropped` discards. `dropForExit` drops held input unmarked. Notices already in `owed` survive a park and are offered only once the user resumes, so an exit starts no process on its own. `closeShells` clears origins and owed completions for archive, delete, and shutdown.

Gaps:

- `TestLiveStopContract/pi` does not pass (F1). On Pi, the Stop at an unanswered approval with a parent message queued, the repeated Stop and send cycles, and the Stop race with a short reply never ran against this change. The new `earlier completion` live pass does drive Pi through a Stop at an Ox shell approval with a completion queued, and the work log records it passing; it does not assert the stopped result's attribution or the parent's drop notice.
- I ran one live test, `TestLiveStopContract/pi`, once, as a diagnostic. I did not repeat `TestLiveManagedShell`, `TestLiveSteering`, or the Claude Code and Ur Stop-contract runs; their results are the work log's.
- I did not run the Stop-contract test on `main`. That its failure is independent of this change rests on the evidence in F1, not on a comparison run.

## Summary

| ID | Severity | Category | Fix     | Title                                                                      |
| -- | -------- | -------- | ------- | -------------------------------------------------------------------------- |
| F1 | Medium   | Testing  | Trivial | Pi's Stop-at-approval setup contradicts the test's own earlier instruction |

## F1. Pi's Stop-at-approval setup contradicts the test's own earlier instruction

Medium · Testing · Trivial (not fixed here) · `internal/server/live_stop_test.go:558`

The plan requires `TestLiveStopContract` on Pi. It fails before its Pi-only Stop assertions run: the setup turn ends with a normal result and no approval, so `shell setup did not reach approval` fires at line 563. The failure is in the test's setup, not in Ox and not in this change.

The cause is a contradiction between two prompts the test sends the same child. At line 530 the replacement step tells it `The shell task is over. Reply briefly without using tools.` Nothing later lifts that instruction. At line 558 the Pi-only step asks it to `Use the shell tool to run ping -c 25 127.0.0.1`. The model keeps the standing instruction and declines the tool. The earlier shell setup at line 510 avoids the same trap by opening with `The counting task is over.`; the Pi-only setup has no such opening.

So the test fails on what the model chose, which `AGENTS.md` (**Tests**) rules out, and Pi's Stop contract has no passing live check for this change or any other until the setup is fixed.

### Evidence

One unmodified diagnostic run, `OX_LIVE=1 go test -race -count=1 -run '^TestLiveStopContract$/^pi$' -v ./internal/server`, with `OX_LIVE_PI_MODEL` unset, failed in 27 s at the step the work log's diagnostic run failed at. The result text the failure prints is the model's refusal:

> I haven't run the ping. You ended the shell task, so I'm not using tools. I also haven't written the 1–200 count, since you asked for brief replies. If you want either one, tell me and I'll do it.

Two runs failed at this step with the same normal result. The work log's first run also failed on Pi, after 24 s, without recording where. The outcome is repeatable, not a flake to rerun past.

Ox could not have skipped the approval had the tool been called. The live sessions run in Manual (`live_stop_test.go:88`), and `autocheck.Route` returns `Ask` for every shell call in Manual (`internal/autocheck/route.go:51`).

The test file is not in the staged diff. Line 530's prompt dates from #594 and the Pi-only setup prompt from #603 (`git log -L`), both before this change.

### Fix

Needed, in `internal/server/live_stop_test.go` only, with no assertion changed: make the Pi-only setup prompt at line 558 lift the earlier no-tools instruction, as line 510 does for the counting task. For example, open it with a sentence that says the no-tools replies are over and tools are allowed again. Then run the plan's live command once; if the setup still does not reach approval, stop and report the printed result text.

The file is outside the plan's listed files, but the plan's own Checks cannot complete without it, so it belongs with this change unless the user prefers a separate one.

One dependence stays and cannot be removed here: the step needs Pi blocked in a tool call, which only the model can start. If the test made the `shell` call itself, Pi would not be waiting on it, and the contract under test is what a cancelled approval frees Pi to take (`internal/pi/agent.go:626-628`). Every hold-at-approval step in the live suite shares this, including the new `earlier completion` pass, whose prompts carry no conflicting instruction.

## Checks run

- `go test -race -count=10 -timeout=600s -run 'TestShellTurnScope|TestStopKeepsEarlierCompletion|^TestStopDropsUntakenNotice$' ./internal/server`: passed, ten runs of all nine cases.
- `make test-go`: passed. Every package's test result came from Go's cache for the unchanged staged tree.
- `OX_LIVE=1 go test -race -count=1 -run '^TestLiveStopContract$/^pi$' -v ./internal/server`: failed, once, as recorded in F1. Run as a diagnostic; it verifies nothing about Pi's Stop contract.

## Verdict

The code delivers the plan. The session owns held input and owed notices in one file, an earlier turn's untaken completion survives Stop under a new message ID behind the user's prompt or replacement, the stopped turn's own completions and an exit's cancellations stay discarded, and no notice is sent from inside an adapter callback. I found no defect in the changed code or in the new unit tests.

The change is not fully verified: F1 leaves Pi's live Stop contract unrun. F1 is a pre-existing, repeatable setup contradiction in the test, fixable by a prompt change without touching an assertion, and it needs fixing before the plan's checks can be called complete.
