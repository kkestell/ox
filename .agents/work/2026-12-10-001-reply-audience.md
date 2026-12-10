# Route child replies by the inputs actually taken

## Plan

`.agents/plans/2026-12-10-001-reply-audience.md`

## Summary

User-only turns stay in the child, session-only turns report as before, and shared turns notify the parent without forwarding a successful reply. Children can queue a separate `report_to_parent` update without ending a turn. Automatic and explicit reports use the same idle, pause, and archive rules.

## Departures from the plan

- Added live routing coverage on Claude Haiku, Pi Haiku, and Ur DeepSeek. The test drives MCP directly; it verifies real prompt uptake and completed model turns in the parent, not whether a model chooses to call an MCP tool. A held shell approval lets the user steer into an existing turn. The inputless background-result case uses a Claude protocol stand-in.
- The live parent is told its child has further work: without that context, both Haiku harnesses correctly archived the child after the first update. The counting task in the Stop test is scoped to one turn so its instructions do not conflict with a later tool call.
- Updated two more consumers of the contract: the lifecycle matrix now sends child work from the parent, and the screenshot scene's inherited tool catalog lists the new tool.

## Checks run

- `go test ./internal/server -run TestFixtures -update` regenerated the MCP and harness catalogs. Early test failures identified stale report counts, an unpublished first approval, a too-short fixture ID, and an old tool-list expectation; corrected the fixtures and event waits.
- `make test-go`: Go formatting, static checks, and the full race-enabled suite passed.
- `TestLiveStopContract` passed on all three harnesses, including deferred drop-only delivery after a user-led turn. Streaming detection accepts reasoning or answer output; waiting only for answer text left DeepSeek's shell approval waiting indefinitely.
- `make test-web`: lint, 244 Vitest tests, 169 Playwright tests passed; 17 platform-specific cases skipped.
- `make format-docs`; `git diff --check`: clean.
- With `.env` exported, `OX_LIVE=1 go test -race -count=1 -run '^TestLiveReplyAudience$' -v ./internal/server` passed all three harnesses. User-only input left the child unread and the parent parked. Explicit and parent-only reports each started one real parent turn. A user steer taken during the parent's task left the child unread, and the parked parent took only the shared-turn notice.

- `make test-live` exited 2. All six reply-routing and Stop cases passed, as did `TestLiveUr`, `TestLivePi`, and Claude's child-session and child-report cases. Two other Claude cases failed: `TestLive/read_long_transcript` expects at least 38,000 characters in one result, but `read_session` returned its documented 8,000-character page with a cursor; `TestLive/top-level_session_asks` expected one approval and observed two. Neither transcript pagination nor top-level approval handling changed here. These failures were not rerun for a pass.

## Manual verification

- `make screenshots ONLY=parity-tools-ox`: inspected the light/dark desktop and phone captures. `ReportToParent` has the Reply icon and the first line of the update; the narrower phone row truncates the summary. Captures: `.state/screenshots/parity-tools-ox/`.
- Served the scene with `scripts/screenshots.py serve parity-tools-ox`, ran its printed relay command, and opened `/#Oi6bJ5eRn9h` in Safari with `xcrun simctl openurl` on the booted `Ox` simulator. Inspected `simulator-dark.png` in the same capture directory.
- `make run-dev`: http://127.0.0.1:50035.
