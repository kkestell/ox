# Incremental Markdown rendering and closed Thinking rows

## Scope and coverage

Uncommitted working tree on branch `incremental-markdown`, base `git merge-base origin/main HEAD`, against `agents/plans/2026-11-29-incremental-markdown.md` (issue #235). No children: web-client-only change.

Gaps:

- The implementer's Tests proved and Checks were not passed on in the request, so I ran the checks that observe the change myself (see Checks run). I did not run `make test` or the full `make e2e`.

## Summary

| ID | Severity | Category   | Action   | Status | Title                                                                  |
| -- | -------- | ---------- | -------- | ------ | ---------------------------------------------------------------------- |
| F1 | Medium   | Testing    | Fix      | Open   | Synthetic `toggle` dispatch and `flush()` are protected by no test     |
| F2 | Low      | Testing    | Fix      | Open   | Settling test has a dead assignment                                    |
| F3 | Low      | Conventions | Fix     | Open   | `cmd/ox/web/AGENTS.md` suite list line exceeds the wrap width          |
| F4 | Low      | Ownership  | Rejected | —      | `render.update` mutates renderer state inside `createEffect`'s compute |
| F5 | Low      | Conventions | Rejected | —     | `markdownIt.ts` instead of the plan's `markdown.ts`                    |

## F1. Synthetic `toggle` dispatch and `flush()` are protected by no test

Medium · Testing · Fix · `cmd/ox/web/src/SessionView.tsx:29`

`keepRowInPlace` dispatches `new Event("toggle")` and calls `flush()` so the row's `<Markdown>` exists before the summary is measured. The only spec that exercises it ("reasoning shows collapsed…") passes with both lines removed, so the hack is either unneeded or unobserved. A reviewer cannot tell which, and it adds a fake event, a second `setOpen` on the browser's real `toggle`, and a coupling to Solid's `flush`.

### Evidence

Removed the dispatch, the `flush()` call, and the `flush` import; `npx playwright test -g reasoning` passed. Restored afterwards.

### Action

Make the spec observe the behavior: put the Thinking row at the bottom of a transcript long enough to scroll (long reasoning text) and assert the summary's `y` is unchanged after the click and after another delta. If it fails without the hack, keep the hack. If it cannot be made to fail, delete the dispatch and `flush()`, since the content then appears one task later without moving the summary. Also consider the simpler design that avoids a synthetic event entirely: set the `open` signal from `keepRowInPlace` itself by lifting the open state out of `onToggle` (the click handler is the only place the row opens, and `details.open` is set from `open()`), and keep `onToggle` only for keyboard-driven toggles if any exist. Pick the simpler one if the strengthened test passes with it.

## F2. Settling test has a dead assignment

Low · Testing · Fix · `cmd/ox/web/markdown.test.mjs:88`

`({ appended: tail } = { appended: "" });` assigns a value that the next lines overwrite. It is leftover and misleads the reader about what `tail` holds.

### Action

Delete the line. The test stays otherwise unchanged. Also make the last assertion check the tail holds only the final paragraph, not just that it omits paragraph 0.

## F3. `cmd/ox/web/AGENTS.md` suite list line exceeds the wrap width

Low · Conventions · Fix · `cmd/ox/web/AGENTS.md:69`

The inserted suite name leaves the line at about 100 columns while its neighbors wrap near 80.

### Action

Re-wrap the paragraph.

## F4. `render.update` mutates renderer state inside `createEffect`'s compute

Low · Ownership · Rejected · `cmd/ox/web/src/Markdown.tsx:21`

The concern: compute could run more than once per value or without its apply, losing an `appended` result and leaving the DOM missing settled blocks.

### Evidence

Probe against solid-js 2.0.1 (`createRoot`, one signal, `createEffect` counting compute and apply runs): initial run 1/1; two writes in one batch gave one compute and one apply (2/2); rewriting the same value ran neither; three writes in one flush gave one each. Compute and apply run in lockstep and an object return value never skips apply. Because `update` takes the whole text, a batch of deltas yields one correct result. A compute throw is not reachable: `md.parse` and `render` do not throw on string input. A disposed `Markdown` takes its renderer with it.

### Action

Rejected: not reached in normal use. The plan's Ownership decision holds: the state belongs to one `Markdown` instance. The effect would desync only if Solid ran compute without apply, which Solid 2.0.1 does not do, and the alternative (calling `update` in apply) would make the compute a pass-through for no gain.

## F5. `markdownIt.ts` instead of the plan's `markdown.ts`

Low · Conventions · Rejected · `cmd/ox/web/src/markdownIt.ts`

The plan names `src/markdown.ts`. The file is `src/markdownIt.ts` and the test imports it.

### Action

Rejected: the name sits beside `Markdown.tsx` without a case-only clash, nothing in the documents names the file, and renaming costs more than keeping it.

## Checks run

- `node --test cmd/ox/web/markdown.test.mjs`: 3 pass.
- `tsc --noEmit` and the Vite build via `npx playwright test -g reasoning`: pass. The spec "reasoning shows collapsed in the transcript, before and after a reload" passes.
- `npx biome check .`: 21 warnings, none in the changed files (CSS specificity warnings elsewhere).
- Spot-check: removed the `toggle` dispatch, `flush()`, and its import; the spec still passed (F1). Restored.
- Solid compute/apply probe (F4).
- Not run: `make test` full suite and full `make e2e`, which the top-level agent runs before committing.

## Verification 1

Working tree after `/ox-work fix`, uncommitted on `incremental-markdown`. Checks: `markdown.test.mjs` (3 pass); e2e "opening and closing a Thinking row keeps its summary in place" and "reasoning shows collapsed…" pass; biome shows only the 21 existing warnings.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | The synthetic `toggle` dispatch, `flush()` and import are removed. A new e2e spec scrolls an overflowing transcript, opens and closes the row, and polls the summary's `y`. With `keepRowInPlace`'s scroll compensation removed it fails (and so does the tool-call spec), so it observes the position. |
| F2 | Resolved | The dead assignment is gone; the test now asserts the tail holds paragraph 49 and not 48. |
| F3 | Resolved | The suite list is re-wrapped. |

No new findings.

## Verification 2

Uncommitted diff over the commit: `SessionView.tsx` only. The summary's `onClick` sets `open` and calls `flush()` before the transcript's delegated `keepRowInPlace` measures, so the text is mounted when the delta is taken. The code change addresses the cause: the delta is now the row's full height, and closing is unaffected (it unmounts on `toggle`, after the row closes). The `mount` guard on `open()` is correct: a second click before `toggle` fires leaves `open` true, and the browser coalesces the toggles to the final state.

| ID | Status | Evidence |
| -- | ------ | -------- |
| F6 | Open   | The spec is unchanged and passes without the fix. |

### F6. The Thinking-row spec passes without the mount-before-measure fix

Medium · Testing · Fix · `cmd/ox/web/e2e/session.spec.ts:449`

The spec polls the summary's `y`, but Chrome's scroll anchoring corrects the -4px miss, so it cannot fail on the ordering bug. F1 asked for a test that fails without the behavior; this one still does not.

Evidence: with `* { overflow-anchor: none !important; }` added through `page.addStyleTag` after the prompt, the spec passes with the fix and fails with the committed `SessionView.tsx` (the version without it). Both runs restored afterwards.

Action: add that `addStyleTag` line to the spec before measuring, with a comment that scroll anchoring would otherwise mask the row's own compensation. Keep the rest of the spec.

Checks: the spec with anchoring disabled, with and without the fix (above); `markdown.test.mjs` unaffected.

## Verification 3

Uncommitted diff: the spec now injects `* { overflow-anchor: none; }` before measuring.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F6 | Resolved | The spec passes with the `SessionView.tsx` fix and fails with the committed version (checked both, files restored). |

No new findings.

## Verdict

Ready to commit. F1 to F3 and F6 are resolved; F4 and F5 are rejected. The top-level agent runs `make test` and the full `make e2e` before pushing.
