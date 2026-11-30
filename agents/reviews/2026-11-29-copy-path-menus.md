# Review: copy paths from menus, and a file tree menu

## Scope and coverage

Reviewed the uncommitted changes in the `copy-path-menus` worktree against base
`122d264` (`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-11-29-copy-path-menus.md`. The working tree holds 14 modified
files and three new ones: the plan, `cmd/ox/web/src/Menu.tsx`, and
`cmd/ox/web/src/clipboard.ts`. The changes to `docs/functional-requirements.md`
(Menus, Copying paths and IDs, File actions) match the plan's Requirement
changes word for word.

Gaps:

- Whether `xdg-open` on a typical Linux desktop leaves a program holding its
  output, or runs the file manager in the foreground, is unconfirmed. The
  xdg-utils source could not be fetched from this sandbox, and no Linux desktop
  was available. F1 is confirmed only by a stand-in launcher.
- The plain-HTTP copy was checked in headless Chromium at a non-secure LAN
  origin using the same textarea steps as `copyText`. It was not checked through
  `make dev` at the tailnet URL or on a phone. The plan assigns that check to the
  implementer.

## Summary

| ID | Severity | Category | Action | Status | Title                                                             |
| -- | -------- | -------- | ------ | ------ | ----------------------------------------------------------------- |
| F1 | Low      | Settling | Fix      | Resolved | Reveal's 10-second bound does not cover a launcher's leftover child |
| F2 | Low      | Testing  | Rejected | —        | The file manager item's label follows `os` with no test of either branch |

## F1. Reveal's 10-second bound does not cover a launcher's leftover child

Low · Settling · Fix · `internal/server/files.go:109`

The plan's Settling decision says `workspace/reveal` always replies within 10
seconds. `reveal` runs the command with `exec.CommandContext` and
`CombinedOutput`. With `WaitDelay` at zero, `Wait` reads the output pipes until
EOF. A launcher that starts a program which inherits its stdout or stderr
therefore holds the request open until that program exits, even after the
context kills the launcher. When the context fires first, the eventual reply is
`signal: killed`, which shows in the tree's alert after the folder has already
opened.

macOS `open -R` hands off to LaunchServices and does not reach this. Whether
`xdg-open` reaches it depends on the desktop (see Gaps). The fix is a few lines
and makes the plan's bound hold.

### Evidence

A Go probe ran a stand-in launcher (`sleep 20 &; exit 0`) through
`exec.CommandContext` with a 2-second timeout and `CombinedOutput`. It returned
after 20 seconds with a nil error. The 2-second bound had no effect.

### Action

Set `cmd.WaitDelay` (about a second) so `Wait` stops reading output that only a
descendant keeps open. Treat `exec.ErrWaitDelay` as success, since the launcher
itself exited cleanly. Keep a Go test in `TestWorkspaceFiles`: a stand-in
`open` and `xdg-open` that start a background `sleep` holding stdout and exit 0.
`workspace/reveal` must reply with success well before the sleep ends. Use
`sleep` with a short lifetime so the test leaves nothing running long.

## F2. The file manager item's label follows `os` with no test of either branch

Low · Testing · Rejected · `cmd/ox/web/src/FileTree.tsx:69`

The plan's test plan asks for one e2e test per system that intercepts the
page's `harness/list` reply, sets `os` to `darwin` or `linux`, and finds Reveal
in Finder or Open containing folder. The implementation instead derives the
expected label from `process.platform`
(`cmd/ox/web/e2e/workspace.spec.ts:277`). On any one machine only one branch
runs. Replacing the ternary with either constant passes on the platform that
matches it, so neither the macOS run nor Linux CI protects the label's
dependence on `oxd`'s reported system.

### Evidence

Traced. On macOS, `process.platform` and `ox.state.os` are both `darwin`. A
constant "Reveal in Finder" passes `a file's menu names its file manager item
for the system oxd runs on`, and on Linux the reverse constant passes.

### Action

Rejected in verification 1. The page sends `harness/list` as an `/rpc` POST,
but the reply arrives on the event stream (`connection.ts`). Rewriting `os`
would mean patching the page's `EventSource`, which `cmd/ox/web/AGENTS.md`
rules out. Making `oxd`'s reported system configurable for tests would add
machinery to protect a one-line ternary.

The existing test already observes both branches across the two environments
that run it. Its `oxd` runs on the same machine as the spec, so it checks Reveal
in Finder in a macOS run and Open containing folder in CI, which runs `make
e2e` on `ubuntu-latest`. A constant label fails in one of the two.

## Checks run

- `make test`: passed (lint, `go test -race ./...`, Node suites).
- `make e2e`: 289 passed, including the eight new tests and the two updated
  menu tests.
- Probe: `CombinedOutput` under `exec.CommandContext` with a 2-second timeout
  waited 20 seconds for a stand-in launcher's background child (F1).
- Probe: in headless Chromium at `http://<LAN IP>` (`isSecureContext` false,
  `navigator.clipboard` undefined), the readonly fixed textarea with `select()`
  and `setSelectionRange` copied the text, and `execCommand("copy")` returned
  true.
- Not run: the tailnet-URL hand check through `make dev` and the phone check
  named in the plan; this review had no `/ox-work` report of them.

## Verification 1

Checked the uncommitted working tree on base `122d264` after `/ox-work fix`.
Since the review, only `internal/server/files.go` and
`internal/server/methods_test.go` changed. `reveal` now sets `cmd.WaitDelay`
to one second and treats `exec.ErrWaitDelay` as success.
`TestWorkspaceFiles` adds stand-in launchers that leave a background loop
holding their output until the test's cleanup.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | With the `WaitDelay` line removed, `TestWorkspaceFiles` fails because the reveal call never returns. With the `ErrWaitDelay` check removed, it fails with `exec: WaitDelay expired before I/O complete`. With the fix, it passes. |
| F2 | —        | Rejected; see F2. |

No new findings. The fix adds no state, and the stand-in's background loop ends
at cleanup.

Checks: `make test` passed on the final tree. The web client is unchanged since
the review's `make e2e` run (289 passed). The phone copy check named in the
plan was not run in this review; it needs the user's phone.

## Verdict

Ready to commit. F1 is resolved and F2 is rejected.
