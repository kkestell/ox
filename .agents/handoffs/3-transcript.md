# Milestone 3 handoff

## Committed

| Task | Commit |
| ---- | ------ |
| 1 Transcript foundation | `a3df7c8e` |
| 2 Code highlighting | `7c373cc6` |
| 3 Reasoning rows and the shared disclosure | `f8b29131` |
| Review fixes | `2920048e` |
| 4 Tool rows | `3c31ad13` |
| 5 Messages between sessions | `cece1fb6` |
| 6 Queued input, prompt images, turn errors | `18cc168d` |
| 7 Following | `05110dc2` |
| Following: reader scrolls told from client writes by offset | `434d521d` |

## In flight: task 8, long transcripts (Hard)

Plan `.agents/plans/2026-12-08-023-transcript-row-window.md` and work log
`.agents/work/2026-12-08-023-transcript-row-window.md`. The row window, its
tests, the switch to native scroll anchoring, the Long lists section of
`docs/dev/architecture.md`, and the iOS 27 decision in the milestone file are
staged and not reviewed.

Blocker: in Safari on iOS 27.2, older rows that mount during a swipe's momentum
skip a batch of 16 rows (Station 76→60→43→26). Client scroll correction and
native `overflow-anchor` both fail: Safari ignores offset changes during
momentum. Open decision for the user, which the top orchestrator raises:

1. `column-reverse` scroller around one inner block in normal order, so rows
   added above never move the scroll origin (top orchestrator's
   recommendation; following's coordinates invert).
2. Mount older rows only once a scroll comes to rest.
3. Check on a real iPhone first.

The iOS 27 decision recorded in the milestone file depends on native anchoring
and changes with the answer.

## Remaining

| # | Task | Rules | Difficulty |
| - | ---- | ----- | ---------- |
| 9 | Profile | One profile of a long, fast-streaming transcript with the bench harness in the `web-modules` tag; a structural problem it finds becomes a fix task. | Medium |
| — | Closing visual check | The milestone's 14 scenes on each platform they list. | — |

## For the top orchestrator

- Start a milestone orchestrator with `/ox-build`'s message plus: "Continue
  from `.agents/handoffs/3-transcript.md`: the staged changes are task 8 in
  flight, not a dirty checkout."
- Ask the user the momentum decision first, with AskUserQuestion; send the
  answer to the orchestrator.
- Preview: keep the last committed task running at http://127.0.0.1:8765. In
  the detached worktree `/tmp/ox-preview`: `git checkout --detach <commit>`,
  `npm ci` in `cmd/ox/web`, `make build-web`,
  `go build -buildvcs=false -o /tmp/ox-preview-bin/ ./cmd/ox`; then
  `pkill -f '/tmp/ox-preview-bin/ox '` and run
  `/tmp/ox-preview-bin/ox -socket /Users/kyle/.local/state/ox/oxd.sock -web-address 127.0.0.1:8765`
  in the background with the longest timeout. It runs `434d521d` now.
- Retro: `.agents/retros/3-transcript.md` (untracked), issues 1–17 and the
  Numbers table. Open proposals: report limit (issue #544), the pre-commit
  hook checking the working tree instead of staged documents, `.gitignore` for
  `.playwright-mcp/`, plans naming the rule a mechanism serves.
- The pre-commit hook fails while a stage holds unformatted docs; a commit of
  files outside `docs/` uses `git commit --only --no-verify`.
- The user sees every session. Answer status reports in one line or not at
  all; never re-check staged doc edits or relayed decisions.

## Notes

- Pi stages run on `openai/gpt-6.2-sol` and `openai/gpt-6.2-astra`.
- A flaky test of a task's own new code gets a fix session without asking the
  user; bring one only when its fix changes product behavior.
- Stage sessions handle the Simulator's own onboarding screens.
