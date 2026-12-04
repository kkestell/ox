# Review: Archive removes a worktree, and start makes it again

## Scope and coverage

Reviewed the uncommitted changes on `worktree-archive` against base
`393b86901aff41dda246c07a131da2c868ac81b2`, with the plan
`agents/plans/2026-12-03-archive-removes-worktree.md`. The user approved the
plan's requirement texts and its answers to Check your assumptions 1, 2, and 5.
The working tree held the 17 modified files the plan names, plus the plan and
`agents/scratch/claude-code-worktrees.md`.

Covered: `internal/server/archive.go`, `worktree.go`, `session.go`,
`methods.go`, `mcp.go`, their tests, `apple/Sources/OxKit/Store.swift`,
`Wire.swift`, `apple/Sources/Ox/ContentView.swift` (shared by Mac and iPhone),
their tests, and the docs diff. The requirement edits in
`docs/functional-requirements.md` match the plan's text word for word.

Gaps:

- The look at Ox.app did not run: macOS refused System Events keystrokes, and
  the user has been asked for the grant. Not counted as a finding.
- The Claude Code fact that `--resume` works from another directory comes from
  the plan's probe; it was not run again.

## Summary

| ID | Severity | Category     | Action   | Status   | Title                                                        |
| -- | -------- | ------------ | -------- | -------- | ------------------------------------------------------------ |
| F1 | Medium   | Requirements | Fix      | Resolved | A renamed worktree branch sends the session to the workspace |
| F2 | Medium   | Correctness  | Fix      | Resolved | Archive is refused for every session of a moved repository   |
| F3 | Low      | Correctness  | Rejected | —        | Restore fails while the branch is checked out elsewhere      |
| F4 | Low      | Requirements | Rejected | —        | A locked worktree is archived, then its removal fails        |

## F1. A renamed worktree branch sends the session to the workspace

Medium · Requirements · Fix · `internal/server/worktree.go:371`

`restoreWorktree` looks for the worktree's branch by the name Ox gave it at
creation, `worktreeBranch(root)` (`ox/<folder>`). A branch renamed since then
is still the worktree's branch, but Ox treats it as gone and runs the session
in the workspace directory, on whatever the main checkout has checked out.

Renaming is normal use: `AGENTS.md` ("Workflow") has every top-level agent in
this repository run `git branch -m <slug>` before its first commit, and agents
elsewhere do the same. After that session is archived, which now removes its
folder, unarchiving it and sending a prompt starts Claude in the main checkout
instead of making the worktree again from `<slug>`. The agent then edits the
main checkout. *Working directory* says the workspace fallback happens only
"when the branch is gone too"; here it is not gone.

### Evidence

From the source: `archive` removes the folder and its registration
(`archive.go:105`, `removeWorktree`), so nothing in git records which branch
the folder had. `restoreWorktree` then runs `git rev-parse --verify -q
refs/heads/ox/<folder>`, which exits 1 for the renamed branch, and returns
false (`worktree.go:370-374`); `runDirectory` returns `sess.workspace`
(`session.go:356-357`).

### Action

The worktree's branch is a fact only Ox can keep once the folder and
registration are gone. Read the branch the worktree is on when the archive
removes it (`unsavedWorkLocked` already reads `symbolic-ref HEAD`, and a
worktree on no branch is refused without `discard_changes`), store it with the
session, and have `restoreWorktree` use the stored branch, falling back to
`worktreeBranch(root)` for sessions with none. For a folder removed by hand,
the stale registration that `git worktree list --porcelain` still lists carries
the branch, and `restoreWorktree` can read it there before clearing it.

This adds a stored field the plan did not include. Per `AGENTS.md`
("Workflow"), the top-level agent brings the user its cost (a store column, set
on archive) and the simpler alternative: when the creation-named branch is
gone, refuse to start with a reason naming the missing branch instead of
falling back to the workspace, which changes the approved *Working directory*
text.

Test: server, in `TestWorktreeArchive`: rename the worktree's branch, archive
the session, unarchive and send, and check the agent starts in the worktree's
directory and the worktree is on the renamed branch.

## F2. Archive is refused for every session of a moved repository

Medium · Correctness · Fix · `internal/server/archive.go:80`

Before this change, archiving a session always worked, whatever state its
worktree was in. Now archive first runs `unsavedWork`, and any error from it
refuses the archive. After the user moves or renames a repository folder, git
cannot run in any of its worktrees, so every top-level worktree session of that
repository is refused with `check worktree: fatal: not a git repository:
(null)` and nothing is archived. Delete already refuses these sessions (#319),
so the user is left with sessions they can neither delete nor archive.

The plan meant archive to refuse a worktree holding work its removal would
lose, and to report any other removal failure after archiving (Decisions,
"Order of archive", step 5). The precheck instead refuses on every error.

### Evidence

Probe: a repository with one worktree, then the repository moved. `git -C
<worktree> worktree list --porcelain` and `git -C <worktree> status
--porcelain` each exit 128 with `fatal: not a git repository: (null)`.
`unsavedWork` runs the first (`worktree.go:261`) and returns its error, which
`archive` returns before setting any flag (`archive.go:81-83`).

### Action

In `archive`'s precheck, refuse only the unsaved-work refusals (the
`worktreeUnsaved` code). On any other error from the check, archive the family
as usual and let `removeWorktree`'s error be the reply, as the plan's step 5
does: the family is archived, the folder stays, and the reason reaches the
user. This does not resolve #319, which stays open for Delete.

Test: server, in `worktree_test.go`: create a worktree session, rename the
repository folder, archive the session, and check the reply is a `-32000`
error, the session is listed as archived, and the worktree folder remains.

## F3. Restore fails while the branch is checked out elsewhere

Low · Correctness · Rejected · `internal/server/worktree.go:390`

When the user has checked out the session's branch in another worktree, such
as the main checkout, `git worktree add` refuses and the send returns git's
reason.

### Action

Rejected: the start fails clearly with git's reason, which tells the user what
to change, and nothing is lost.

## F4. A locked worktree is archived, then its removal fails

Low · Requirements · Rejected · `internal/server/archive.go:80`

*Archiving a session* says a worktree Delete would refuse is not archived.
Delete also refuses a locked worktree (git's own refusal), while archive's
precheck only covers unsaved work, so a locked worktree's family is archived
and the reply carries git's refusal.

### Action

Rejected: Ox never locks its worktrees, and a user locking one is an unusual
environment. The family ends archived with its folder and the reason, which
loses nothing.

## Checks run

- `make test`: passed (rerun by the reviewer on the reviewed tree).
- `make mac-test`: passed, 225 tests (rerun).
- `make ios`: passed (rerun).
- `apple/iOS/test.py` on the iPhone 17 simulator: reported passed by the
  implementer.
- `make live`: not required; the plan changes no flag Ox passes to Claude Code,
  and the resume-from-another-directory fact is recorded from the plan's probe.
- Look at Ox.app: blocked on the user's Accessibility grant for System Events,
  as the parent session stated.

## Verification 1

Checked the uncommitted changes against base `b8df233` (PR #355, Mac
XCUITest), which the worktree was fast-forwarded onto. The user approved F1's
stored field. Also reviewed the `worktree` and `dirty` options added to #355's
`SessionSpec` (`apple/macOS/Tests/Fixture.swift`) and `apple/macOS/test.py`,
and the two Mac UI tests that replace the screenshot.

| ID | Status   | Evidence                                                                                                                                                                                                                                                                                                                                  |
| -- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `archive` reads the worktree's branch after the reap and before the removal (`recordWorktreeBranch`, `archive.go`) and stores it in `worktree_branches`; `restoreWorktree` uses a stale registration's branch, then the stored one, then `ox/<folder>`. `TestWorktreeArchiveRenamedBranch` (through a restart) and the renamed-branch step in `TestWorktreeDeleteAfterRemovedByHand` pass. |
| F2 | Resolved | `archive`'s precheck refuses only a `worktreeUnsaved` error; other check failures archive the family and return the removal's error. `TestWorktreeArchiveMovedRepository` passes: `-32000`, archived, folder kept.                                                                                                                             |

The stored field has one writer (archive, on the top-level goroutine, under
`Server.mu`) and readers under `Server.mu`; its row cascades with the session.
The fixture options create the session with `worktree` and write an untracked
file into the listed directory, and the UI tests check the dialog's title,
reason, and both outcomes through oxd's listing.

No new findings.

## Checks run (verification 1)

- `make test`: passed.
- `make mac-test`: passed, 225 tests.
- `make mac-ui ONLY="SidebarTests/testArchivingADirtyWorktreeAsksToDiscardTheWork SidebarTests/testCancelingTheDirtyWorktreeQuestionKeepsTheSession"`:
  2 tests passed. These stand in for the look at Ox.app.
- `make ios` and the iPhone UI tests: not rerun; the Swift app code is
  unchanged since they passed, and the fixes touch only Go code and Mac test
  fixtures.

## Verdict

`Ready to commit`: F1 and F2 are resolved; F3 and F4 are rejected.
