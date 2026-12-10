# Queue separate turns without delaying steering

## Plan

`.agents/plans/2026-12-10-004-follow-up-queue.md`

## Summary

Send still steers. Queue holds editable tasks in the live session's memory and hands them off one at a time, after the foreground turn and any configuration/held input. Stop and process exit discard unhanded work. No harness, database schema, or relay change was needed.

## Checks run

- `make test-go` — lint and race tests passed. The first lint run requested a tagged switch in the live test; corrected. The daemon tests observe the complete sequence of prompt/result IDs, concurrent clients, configuration, Stop, restart, process exit, skill expansion, image lifetime, and forced image-store failure.
- `make test-web` — types, lint, 248 unit tests and 179 Playwright cases passed; 19 layout-specific cases skipped. The new workflow initially failed on both layouts, and both failures reproduced on their one rerun. The desktop shortcut must wait for the attachment read; the phone long press must run in the foreground tab with the row enabled. Fixed those test preconditions. After guarding an unrelated open edit during removal, the targeted workflow passed on both layouts again (`npx playwright test tests/composer.spec.ts -g 'queues separate turns'` from `cmd/ox/web`).
- `make -f Makefile -f .state/followups/live.mk follow-live` — `TestLiveSteering` with `-race -count=1 -timeout=10m` passed all three real harnesses. The Go overlay changes only Claude/Pi model IDs and Pi's display name; the normal test defaults remain. `.state/followups/live.log` contains the complete ordered events.
- `make format-docs`; `git diff --check` — clean. `make restart-dev` refreshed the checkout's existing stack at `http://127.0.0.1:64915`.

## Manual verification

In the foreground gate, D is original result → A → edited B. E is original input + a steer taken **before** its result → A → edited B. Each later ID was handed, taken, and completed exactly once. The removed task did not run. Stop emptied both lists without resuming the child for its parent.

| Harness / model | D: original → A → edited B | E: original + steer → A → edited B |
| --- | --- | --- |
| Claude Code / `claude-sonnet-5-5` | `R2XzvF9mpuQ` → `NK9c8AzBmSf` → `HgF7Q58V5qC` | `Cs1o84dvWiU` + `GL69KWbzFff` → `D1Cob5GiUXK` → `Je2rdSUzMcc` |
| Pi / `openai/gpt-6.1-terra` | `hSK7qzDeRqi` → `P7rgZbDLrF2` → `iZgP2VJQXYn` | `bzjVFQBm39N` + `9ah4UT89r7m` → `bA1uPd7y8gY` → `jbsWgnxw7J6` |
| Ur / `deepseek/deepseek-v4.1-flash-1017` | `d4EqPhqpwES` → `2s6owMyoJ2C` → `WRKgeSGHm2V` | `WAvPYP65J2Z` + `bdugET56Yoh` → `MTxYfYWELfg` → `WbeMzQ7RrD1` |

1. `make screenshots ONLY='follow-ups skills'` — compared both themes and widths to the unchanged baseline. Same ordinary draft, two pending tasks, Send still primary. Dark pairs: `.state/followups/{desktop,phone}-dark.jpg`; refreshed the two embedded desktop skills captures. The interactive desktop/phone captures are in `.state/followups/pw-isolated/*/follow-ups.png`.
2. On the shared `Ox` simulator, run `make build-web && go build -o .state/followups/ox ./cmd/ox` then `python3 .state/followups/simulator.py`. Open its printed URL with `xcrun simctl openurl "$UDID" "$URL/#Wq7vN2kLx4a"`. Use `axe tap --tap-style physical`, `axe type`, and the software Return key. Queued `Run tests`, `Update guide`, `Remove me` without refocusing; edited the second with a newline, removed the third, then sent `Correct the total` with Send. The keyboard stayed open after Queue, the row editor focused on Edit, and Save was reachable above the keyboard. The first layout exposed a partially covered Save; limiting the scroll to the rows and revealing the active editor fixed it. `.state/followups/sim-final-{list,edit,steered}.png` and `sim-final.log` record three queue RPCs, one edit of `accepted-2`, one removal of `accepted-3`, and one ordinary send; no approval, interrupt, or resume.
