# Review: Route child replies by the inputs they took

## Scope and coverage

Reviewed all staged changes for `.agents/plans/2026-12-10-001-reply-audience.md` against its approved decisions, the architecture and protocol, and `AGENTS.md`. Traced taken inputs across the Claude, Pi, and Ur trackers, the session goroutine's result, idle, exit and park boundaries, stored and published unread positions, report readiness and delivery, MCP tool registration and approval, and the web client's tool presentation and existing child unread support.

The Work live tests exercise real model turns on both sides of the family, including a user steer taken while a child is executing a parent's instruction, and compare the actual inputs taken by the parked parent. The subsequent explicit report is also a barrier against an unexpected automatic user-only report. The Stop tests distinguish a dropped parent message from a taken message. The real harnesses all publish taken inputs through `Tracker.Take`; queued, cancelled, and approval events do not change the audience.

Gaps:

- The live tests call MCP directly rather than require a model to discover and choose `report_to_parent`. They establish actual parent wakeups and the server's tool contract, not model tool selection or end-to-end discovery of the new tool. The inputless follow-up uses a Claude protocol stand-in, not live background work. The review did not repeat the Work visual or live checks.
- `make test-live` did not pass in Work. Its `read_long_transcript` failure is demonstrably pre-existing: commit `262532c4` changed `pageRunes` to 8,000, without updating the unchanged assertion in `liveReadLongTranscript` that one tool result must contain at least 38,000 characters. That resolves the relationship to this change without another live attempt.
- The `top-level_session_asks` failure is not established as a baseline failure. `liveTopLevelSessionAsks` counts approvals for a whole turn and expects exactly one, without correlating them to distinct tool calls. Two model calls could legitimately produce two approvals, but the Work log does not establish whether they did. The approval handler and the `asks: true` setting for `create_top_level_session` are unchanged; the new tool is explicitly in the non-asking set by the same registration rule. The deterministic `TestAutoApproval` and `TestCreateTopLevelSession` checks pass. The baseline evidence is sufficient to rule out the transcript regression, not to certify the whole live suite or diagnose the approval failure. No evidence connects that failure to child reply routing; retain it as a separate unresolved live-test issue rather than rerun it for a pass.

## Summary

| ID | Severity | Category | Fix | Title |
| -- | -------- | -------- | --- | ----- |
| F1 | Low | Testing | Fixed | Explicit report test never exercises an active child turn or a busy parent |
| F2 | Medium | Behavior | Fixed | Coral PR #589: a parent-only nonquiet turn clears an earlier unread reply |

## F1. Explicit report test never exercises an active child turn or a busy parent

Low · Testing · Fixed · `internal/server/report_test.go:288`

The new tool promises to send an update without ending the child's turn, while holding the update until the parent is ready. Both the fake test and the live explicit-report case made the call after the child became idle or parked. An implementation that ended a running child turn or queued the update immediately to a busy parent could pass these explicit-report cases.

### Evidence

The staged `TestReportToParent` waited for `idle(one)` before calling the tool; neither participant was held busy. `TestLiveReplyAudience` likewise waits for the child's `parked` event before its explicit report. The existing automatic report readiness tests exercise busy and paused parents but do not exercise the new tool from an active child.

### Fix

Extended `TestReportToParent` rather than creating another test. Both caller and recipient have a user turn waiting on an approval when the tool is invoked. The test releases the parent, observes the queued report after the parent's initial result, verifies the exact report the parent's model receives, and confirms the child still has its own approval pending. It then approves the child's work and checks that the user's finished turn is unread. Tool refusals and report metadata remain covered.

## F2. Coral PR #589: a parent-only nonquiet turn clears an earlier unread reply

Medium · Behavior · Fixed · `internal/server/session.go`, `internal/store/store.go`

### Evidence

At result or exit, the old code advanced `finished` and, for a parent-only child turn, also advanced `read` to that position. This silently marked every intervening user or shared reply read. Merely leaving the live watermark alone would not fix restart: the store derived `Finished` from the latest nonquiet result or exit without regard to audience. Extended `TestUnread` to retain the unread direct reply, have the parent trigger an approval turn which calls `notify_user`, and verify that the nonquiet result still reports without changing unread. Before any production fix, `go test ./internal/server -run '^TestUnread$' -count=1` failed: `parent-only non-quiet turn moved child unread from 46 to 0`.

### Fix

The session goroutine decides once whether a result or exit marks the session unread, excluding parent-only child turns and quiet results. Only those events advance `finished`; only explicit mark-read advances `read`. The same decision is stored with each event as `marks_unread`, so restart derives `Finished` without reinterpreting result quietness or reconstructing audience. Migrating existing history preserves its previous unread positions. No change to result payloads, quietness, explicit notification requests, or report delivery.

`TestUnread` additionally verifies no unread/read notices for the parent-only result or exit, the exact original unread position after daemon restart, and explicit mark-read clearing it. `TestSharedTurnReportsItsEnd` verifies a shared reply survives a later parent-only interrupted result; `TestReads` verifies that store reconstruction excludes an unmarked nonquiet result and that schema migration derives the prior positions. The interface and protocol guides describe the preserved unread mark.

### Checks

- The pre-fix `TestUnread` failed on the new assertion as described above.
- `go test ./internal/store ./internal/server -run '^(TestReads|TestSessionsReadBack|TestUnread)$' -count=1` — passed after the fix.
- `go test -race ./internal/server -run '^(TestUnread|TestSharedTurnReportsItsEnd)$' -count=1` — passed, including parent-only exit and shared reply follow-up.
- `make format-docs && make test-go` — passed, including formatting, lint, static checks, and the full race-enabled Go suite.

## Checks run

- `go test -race ./internal/server -run '^(TestReportToParent|TestSharedTurnReportsItsEnd|TestOwnTurnKeepsAudience|TestStopRacesNaturalCompletion|TestUnread|TestMCPProtocol|TestCreateTopLevelSession|TestFixtures)$' -count=1` — passed.
- `go test -race ./internal/claude -run '^TestAutoApproval$' -count=1` — passed.
- `make test-go` — formatting, lint, static checks and full race-enabled Go suite passed after F1.
- `git diff --check` and `git diff --cached --check` — clean.

Work's passing real Claude Haiku, Pi Haiku and Ur DeepSeek routing and Stop tests, browser checks and screenshot verification are recorded in `.agents/work/2026-12-10-001-reply-audience.md`. No failing live case was rerun in review.

## Verdict

The implementation follows the approved audience rules, including inherited audience for inputless results, shared-turn notices, and independent explicit reports. F1 closes a test gap; F2 fixes the subsequently confirmed unread regression in live and stored state. The full live-suite result remains failed for the reasons and limits above; the F2 regression is covered by deterministic server and store tests.
