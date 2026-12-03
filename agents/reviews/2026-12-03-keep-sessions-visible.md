# Keep every session and workspace visible

## Scope and coverage

Uncommitted changes on `keep-sessions-visible` over base `aeeb72d` (HEAD,
`git merge-base origin/main HEAD`), 26 modified files plus the untracked plan,
reviewed against `agents/plans/2026-12-03-keep-sessions-visible.md`.

The change delivers the plan's Goal: the auto-archive sweep, `archiveAfter`,
`activeAt` and its store subquery, `auto_archive_minutes`, `showArchived`, the
Show Archived Sessions toggle, and the collapsed empty-workspaces group are
gone, with no reference left outside `agents/`. `sidebarTree` orders unarchived
pinned, unarchived unpinned, then archived top-level sessions, children under
their parent archived or not. `sidebar` returns one section per workspace not
hidden, by name. Every Mac workspace header carries the workspace menu, and the
list's selection menu keeps only its session branch. Archived pinned sessions
keep their pin, as the user decided.

`docs/functional-requirements.md` carries the plan's Requirement changes word
for word: Session order, Workspace order, Pinning sessions, and Showing archived
sessions changed, Archiving idle sessions removed. The documentation updates in
`docs/configuration.md`, `docs/protocol.md`, and `docs/architecture.md` match
the plan's list and the code.

The implementer's departure from the plan, two `StoreTests` navigation tests,
is sound. The fixture's archived session `Tg1qhqfJq47` now lists last, so:

- `nextAndPreviousSessionStopAtTheEndsAndSkipCollapsedChildren`: after
  collapsing `top`, Next from `top` now reaches the archived row
  (`order.last`) instead of staying put, and Previous returns to `top`
  (`order[1]`). The test still checks that collapsed children are skipped and
  that Next stops at the end.
- `aSelectionHiddenByACollapseMovesToTheEnds`: the old selection,
  `order.last`, is now the archived row, which a collapse of `top` does not
  hide. Selecting `top`'s first child keeps the test on its subject: a
  selection the collapse hides moves to the first row on Next and the last on
  Previous.

Open `bug` issues read; #316 (auto-archive strands an orchestrating session) is
resolved by removing auto-archive, and the pull request should close it.

Gaps:

- The other worktree's archive and unarchive MCP tools
  (`agent-archive-tools`) are out of scope.

## Summary

| ID | Severity | Category | Action   | Status | Title                                                       |
| -- | -------- | -------- | -------- | ------ | ----------------------------------------------------------- |
| F1 | Medium   | Settings | Rejected | —      | An existing config with `auto_archive_minutes` stops `oxd`  |
| F2 | Low      | Testing  | Record   | Open   | `TestLifecycle` times out on worktree creation under load   |

## F1. An existing config with `auto_archive_minutes` stops `oxd`

Medium · Settings · Rejected · `internal/config/config.go:86`

Every existing configuration file carries `auto_archive_minutes`, since it was
required. With the field gone from `Config`, `DisallowUnknownFields` makes
`oxd` refuse to start with `json: unknown field "auto_archive_minutes"` until
the user deletes the line. The user's own `~/.config/ox/config.json` has it at
line 92.

### Evidence

Traced `Load` (`internal/config/config.go:76-92`) and read the user's
configuration file.

### Action

Rejected: this is the documented behavior. `docs/configuration.md` states that
`oxd` refuses to start on an unknown field, `AGENTS.md` rules out compatibility
layers, and #300 removed `web_address` the same way, with a test of the
refusal. The top-level agent should tell the user to delete the line from
their configuration before installing this build.

## F2. `TestLifecycle` times out on worktree creation under load

Low · Testing · Record · `internal/server/client_test.go:71`

The test client waits at most 5 seconds for each message. `TestLifecycle`
creates Git worktrees, and under heavy load (load average about 10, with a
`make dev` build and `make mac-test` running) a creation took longer, so the
test failed with no defect in the code. The change does not touch
`TestLifecycle` or the client's timeout.

### Evidence

The implementer's `make test` failed twice in `TestLifecycle` waiting more than
5s for worktree creation, then passed alone in 17s and on the third full run.
`make test` passed here on the final tree. No open `bug` issue records it.

### Action

Open a `bug` issue: `make test` fails intermittently in `TestLifecycle` when
worktree creation takes more than the test client's 5-second wait, as it does
while other builds run. Worst cost: a false failure that blocks or delays a
change's checks. Found during this change's `make test` runs (two failures,
passing alone). Waits on a fix that bounds the wait by the event rather than a
fixed 5 seconds for steps that run Git.

## Checks run

- `make test`: passed (run here on the final tree; the implementer's third full
  run also passed, see F2).
- `make mac-test`: passed (run here; 219 tests in 17 suites).
- `make ios` and `apple/iOS/test.py 376430E0-3B9E-4594-A3FC-918B17992E32`:
  passed, as the implementer reported.
- Mac look: read `/tmp/ox-bij-shots/sidebar.png`,
  `/tmp/ox-bij-shots/workspace-menu.png`, and
  `/tmp/ox-bij-shots/workspace-menu-busy.png`. Empty and archived-only
  workspaces list by name, archived rows sit below the rest with the archived
  pinned session keeping its pin, and both a busy and an empty workspace's
  header menus show New Session… and Remove Workspace… only.
- `make live`: skipped; the change does not alter how Ox drives Claude Code.

## Verdict

Fixes needed: open F2's `bug` issue. No code changes are needed.
