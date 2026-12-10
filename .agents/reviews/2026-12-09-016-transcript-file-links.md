# Review transcript file links

## Scope and coverage

Reviewed the staged change against `.agents/plans/2026-12-09-012-transcript-file-links.md`, AGENTS.md, and the web-client and architecture documentation. Traced local link resolution, Markdown rendering, streaming projection, received and sent messages, listing notifications, navigation, and the file reader's directory boundary. No brief was linked by the plan.

Gaps:

- No new live-harness or visual checks in this review; Work already checked the feature at desktop and phone widths and in the iOS simulator.
- Did not profile rendering performance; the cache finding is confirmed by the listing update trace and a focused cache test.

## Summary

| ID | Severity | Category    | Fix   | Title                                      |
| -- | -------- | ----------- | ----- | ------------------------------------------ |
| F1 | Medium   | Performance | Fixed | Listing updates invalidate Markdown caches |
| F2 | Low      | Testing     | Fixed | Same-checkout received links not exercised  |

## F1. Listing updates invalidate Markdown caches

Medium · Performance · Fixed · `cmd/ox/web/src/Transcript.tsx:161`, `cmd/ox/web/src/markdown.ts:48`

The new cache was keyed on a `FileLinks` object's identity. A selected session's running, idle, unread, or other listing updates replace its `ListedSession` object without changing its directory. That invalidated the viewer's context, re-rendered all mounted rows, and parsed and highlighted previously finished Markdown again. Every listing update also recreated the map holding received messages' contexts, even when their senders' directories were unchanged. This contradicts the web client's finished-row cache decision and the plan's intent to key context on the directory.

### Evidence

`store.ts`'s `changeSession` and its `session/update` and `session/unread` branches replace the changed session and listing references. The staged transcript used those references as dependencies of `useMemo`; `renderRow` compared the resulting context by identity. Extending the Markdown test to call `renderRow` with an equivalent context object failed: the returned HTML object was new despite identical values.

### Fix

Pass the viewer directory and author base as primitive props to the memoized row. Derive a received row's base from the listed sender, and construct a `FileLinks` value only when a row renders. Compare the cache's context by its three field values so it also survives row remounts. The existing Markdown test now checks both reuse with an equivalent context and invalidation when the base changes.

## F2. Same-checkout received links not exercised

Low · Testing · Fixed · `cmd/ox/web/tests/transcript.spec.ts:120`

The new end-to-end test covered a received link from a separate worktree only. Disabling local links for all received messages would have passed that assertion, despite the required behavior for messages from a session sharing the checkout.

### Fix

Extend the existing scene with a listed sender in the viewing session's directory and assert its received relative link carries the viewing session's file route. This runs alongside the existing outside-worktree assertion on both layouts.

## Checks run

- `cd cmd/ox/web && npx vitest run src/markdown.test.ts` with the strengthened cache assertion before the fix: reproduced F1 (one expected failure).
- `make test-web` after fixes: lint and TypeScript passed, 237 unit tests passed, 169 Playwright tests passed, 17 layout-specific skips. No retries.
- `git diff --check` and `git diff --cached --check`.

## Verdict

Ready to commit. F1 preserves the existing rendering cache and F2 covers positive received-message link resolution. The staged behavior matches the plan.
