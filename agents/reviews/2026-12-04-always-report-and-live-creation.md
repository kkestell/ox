# Report every turn, and create live sessions through one helper

## Scope and coverage

Reviewed the uncommitted changes on base `d5cf6b7` (`HEAD`, also
`git merge-base origin/main HEAD`) against
[the plan](../plans/2026-12-04-always-report-and-live-creation.md): twelve
modified files in `cmd/ox-mcp`, `docs`, `internal/server`, and
`internal/ur/engine`, plus the untracked plan.

Covered:

- The removal of report suppression in `report.go`, `session.go`, `mcp.go`,
  and Ur's forwarder, and every remaining reader of `_meta`, `told`, and
  `reporting`. None remain outside `docs/harnesses/claude-code.md`, which the
  plan keeps as an observation of Claude.
- `sess.report` now runs for every session. Its only callers, `session.update`
  and `deliverFirst` through it, release `Server.mu` before calling it, and it
  drops reports for a session with no recipient, as before.
- The requirement diff in **Session reports** matches the plan's approved text
  word for word. The protocol and architecture edits match the plan's
  Documentation updates, and no other document describes suppression.
- `TestChildReports`, `TestUr` in `cmd/ox-mcp`, and the live tests. All five
  ordinary live creations go through `createLive`. The "waiting on approval"
  case reads in arrival order through the client's backlog, so the child's
  report cannot be skipped, and the history count of 8 follows from replacing
  the deleted case's two reports with this case's one.
- Issue #381 concerns a section of `TestChildReports` this change leaves
  untouched.

Gaps:

- No UI checks, as the user directed. Ox.app and the protocol shapes it reads
  are unchanged.

## Summary

No findings.

## Checks run

- From the `/ox-dev-work` final response: `make test` and `make live` ran on
  the final tree and passed. `make live` passing shows `TestLivePi` reaches its
  harness assertions, which resolves #376.
- This review ran no checks.

## Verdict

`Ready to commit`. The change resolves #382 and #376.
