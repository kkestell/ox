# Review: sidebar drafts

## Scope and coverage

Base: `git merge-base origin/main HEAD` (`f59c8ac`, main). Reviewed the uncommitted working tree on branch `sidebar-drafts` against `agents/plans/2026-11-29-sidebar-drafts.md`: `App.tsx`, `NewSessionView.tsx`, `Sidebar.tsx`, `drafts.ts`, `style.css`, `drafts.test.mjs`, `e2e/drafts.spec.ts`, the `session.spec.ts` and `ui.ts` edits, the Makefile and `cmd/ox/web/AGENTS.md` test list, and the requirements diff. The requirements diff matches the plan's three changes word for word. `docs/architecture.md` states no memory-only page state, and its client-module table is not exhaustive, so it needs no edit.

Gaps:

- No phone or headless-Chrome visual check of the row's look; the user judges the views.

## Summary

No findings.

## Checks run

- `make test`: passed (Go and 69 Node tests).
- `make e2e`: 275 passed, 4 skipped, no failures and no flakes on this run. The implementer's one timeout in `layout.spec.ts` ("every control is reachable with nested tab groups") did not recur. That spec drives tab groups and does not create or open a draft, and the change adds no code on its path, so the timeout is load-related, not caused by this change.
- Spot check: removing the `ox.ready()` gate from the draft-drop effect fails three `drafts.spec.ts` specs (reload keeps text and settings; stale model; unlisted workspace). The edit was reverted.

## Verdict

Ready to commit.

## Pull request review (Coral)

- **Fix:** `offered` refused a model with no effort levels, whose effort is empty, so such a draft's settings reset to the defaults. `offered` now takes an empty effort for that model; `drafts.test.mjs` covers it.
- **Reject:** the startup read of `localStorage` is unguarded, so a browser with site data disabled fails to render. That is an unusual environment, outside normal use.
- **Fix (found while taking screenshots):** the draft row set no `--depth`, so its padding was dropped and its icon sat left of the session dots.
