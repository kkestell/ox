# Web client tools, store, and connected shell

## Scope and coverage

Reviewed the staged client tools, store, connection, and shell, including the
relay, stand-in daemon, and screenshot capture code they call. Judged the
change against `.agents/plans/2026-12-08-001-web-client-tools.md`, its work log,
the Tools section of Foundation, and `AGENTS.md`.

Gaps:

- Did not run `make compare` or `make test-live`, as directed. The work log
  records the desktop compare; the review exercised both browser projects,
  not visual parity or the iOS Simulator.
- All new tests import interfaces or rely on the client and test harness
  introduced by this change. The base revision has only the empty HTML,
  package files, and tooling configuration under `cmd/ox/web`, so none can run
  against it. The detached-worktree check is not applicable.

## Summary

| ID | Severity | Category    | Fix   | Title                                             |
| -- | -------- | ----------- | ----- | ------------------------------------------------- |
| F1 | Medium   | Correctness | Fixed | Same-second edits leave the embedded build stale   |
| F2 | Low      | Testing     | Fixed | Shell test shows no evidence of the loading state  |
| F3 | Low      | Testing     | Fixed | Visibility test passes without switching to timer |

## F1. Same-second edits leave the embedded build stale

Medium · Correctness · Fixed · `Makefile:62` (before fix), `Makefile:64` (after fix)

GNU Make 3.81, shipped with macOS, compares modification times only to the
second. A source edit or file-list change later in the same second as the last
build therefore does not trigger Vite, despite the build-input requirement.
The work log acknowledges this limitation and ages files artificially during
its build checks. It is reachable during automated edits and rapid build-test
cycles. The same timestamp issue affects package-lock changes and the
`node_modules` prerequisite.

### Evidence

Ran `make build-web`, then used Python `os.utime` with nanosecond timestamps to
set `dist/index.html` to `1796752174100000000` and `src/App.tsx` to
`1796752174200000000`. A second `make build-web` did not invoke Vite. In the
same check, `find cmd/ox/web/src/App.tsx -newer cmd/ox/web/dist/index.html -print`
correctly found `App.tsx`.

### Fix

Keep the file-list prerequisite, but run the two timestamp-dependent recipes
on every invocation and use `find -newer` to decide whether to build or install
dependencies. It compares subsecond times on macOS. The existing prerequisites
still determine ordering; `-prune` prevents descending into `node_modules`.
Mark `FORCE` phony.

Repeated the build-input check with controlled same-second timestamps (dist
`1796752275100000000`, source `1796752275200000000`), an added file with an
older timestamp, a rename, a deletion, and unchanged inputs. All changes
rebuilt and unchanged runs left the build alone.

## F2. Shell test shows no evidence of the loading state

Low · Testing · Fixed · `cmd/ox/web/tests/shell.spec.ts:19` (before fix),
`cmd/ox/web/tests/shell.spec.ts:30` (after fix)

The shell must be busy until the listing arrives. The Playwright test watches
the two outgoing requests and checks only `aria-busy="false"` eventually. This
allows the shell to claim it has loaded even while the listing is pending.

### Evidence

Temporarily changed `App.tsx:6` to render `aria-busy={false}` and ran
`npx playwright test tests/shell.spec.ts` from `cmd/ox/web`. Both browser
projects still passed. Restored `App.tsx` before making the fix.

### Fix

In the existing test, gate the listing POST until the shell's `aria-busy` is
true, then allow the request through to the real relay and stand-in daemon.
Check it becomes false as before. No sleeps, fake responses, or client changes
are needed. Both browser projects pass with the fixed test.

## F3. Visibility test passes without switching to timer

Low · Testing · Fixed · `cmd/ox/web/src/scheduler.test.ts:42`

The visibility-change test advances fake time by 50 ms and checks that the
scheduled run fires once. A pending fake animation frame also fires within
that interval, so the test does not distinguish the required move to the hidden
page's timer from leaving a frame scheduled.

### Evidence

Temporarily replaced `visibilityChanged` in `scheduler.ts` with an empty
function and ran `npx vitest run src/scheduler.test.ts` from `cmd/ox/web`. All
five tests still passed. Restored `scheduler.ts` before making the fix.

### Fix

Assert that no run fires during the first 49 ms after hiding the page, then
assert one run at 50 ms and no later run. This distinguishes the timer from the
old frame and preserves the check that the original schedule was cancelled.

## Checks run

- `git ls-tree -r --name-only HEAD cmd/ox/web` — confirmed the new tests cannot
  run against the base revision.
- `make build-web` with controlled nanosecond timestamps before the fix —
  failed the same-second rebuild requirement (F1), despite returning zero.
- `find ... -newer ... -print` — distinguished subsecond times.
- `npx playwright test tests/shell.spec.ts` with the temporary always-loaded
  mutation — both projects passed, confirming F2.
- `npx vitest run src/scheduler.test.ts` with the temporary no-op mutation —
  all five tests passed, confirming F3.
- `make build-web` checks after fixes — passed for unchanged, same-second edit,
  add, rename, and delete.
- `make test-web` — first run failed on formatting the new Playwright assertion;
  corrected formatting. Next run passed Biome, TypeScript, all 14 Vitest tests,
  and both Playwright projects.
- `make test-go` — passed lint and all Go race tests.
- `git diff --cached --check` and `git diff --check` — passed.

## Verdict

The change delivers the scoped tools and minimal shell. F1 closes the known
same-second build-input gap; F2 and F3 make the tests distinguish the required
state transitions from broken ones. All three findings are fixed; no product
decisions remain.
