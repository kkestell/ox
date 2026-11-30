# Git edge cases in Changes and delete

## Scope and coverage

Uncommitted changes on `show-detached-commit` at base `275a759`, against
`agents/plans/2026-11-30-show-detached-commit.md` and issue #261 (F7, F8, F11).
The working tree held the 11 modified files of the change and the untracked
plan.

The requirements diff matches the plan word for word: only **Changes view** and
**Deleting a session** change, with the approved text. The change delivers F7
(the listing always carries `head`, shown in both places with its icon) and F11
(one entry per untracked nested repository). F8 is delivered for the plan's
cases, but the new submodule check refuses worktrees it should delete (F1).

Gaps:

- No `/ox-work` final response came with the request, so the checks below are
  the ones this review ran itself.
- A submodule pinned at a commit fetched by hash alone, in a full clone (a pin
  on a deleted branch), was not probed.

## Summary

| ID | Severity | Category     | Action | Status | Title                                                             |
| -- | -------- | ------------ | ------ | ------ | ----------------------------------------------------------------- |
| F1 | Medium   | Correctness  | Fix    | Open   | Delete refuses a submodule pinned at a tag or shallow commit      |
| F2 | Medium   | Requirements | Fix    | Open   | A nested repository's folder lost its added color in the tree     |

## F1. Delete refuses a submodule pinned at a tag or shallow commit

Medium · Correctness · Fix · `internal/server/worktree.go:281`

The submodule check treats any commit under the submodule's `HEAD` that no
remote-tracking branch reaches as a local commit. A checked-out submodule's
`HEAD` often is not reachable from `refs/remotes`, with no commit made in it:

- the superproject pins a commit that only a tag reaches, such as a release
  commit off every branch;
- the submodule is cloned shallow (`shallow = true` in `.gitmodules`, or
  `submodule update --depth 1`) and the pinned commit is not the tip of the
  default branch, so Git fetches it by hash and no ref reaches it.

Deleting such a session fails with
`worktree has submodule commits that are not pushed`. The user made no commit,
cannot push one, and cannot delete the session from Ox. The approved
requirement refuses only a submodule with commits that are not pushed.

### Evidence

Probe in a temporary directory with the plan's command,
`git submodule foreach --quiet --recursive 'git rev-list -n1 HEAD --not --remotes'`,
in a fresh worktree after `submodule update --init`:

- Superproject pinned at a commit only tag `v1` reaches: prints the pinned
  commit. With `--not --remotes --tags`: prints nothing.
- Submodule added from a `file://` URL, pinned at `main~1`, updated with
  `--depth 1`: the clone holds the pinned commit alone, `origin/main` is the
  tip, and the command prints the pinned commit.

### Action

Exclude what Git fetched, not only remote-tracking branches: tags, and in a
shallow submodule the commits its shallow file lists, which are the commits
fetched without their history. In `removeWorktree`, run in each submodule:

```sh
git rev-list -n1 HEAD --not --remotes --tags $(cat "$(git rev-parse --git-path shallow)" 2>/dev/null)
```

A commit made on top of a fetched commit still prints, so the plan's refusal
holds. Update the comment above the check to name what counts as found
elsewhere.

Test: `TestWorktreeDelete` in `internal/server/worktree_test.go`, beside the
existing submodule cases: a submodule pinned at a commit only a tag reaches
deletes, and a submodule added from a `file://` URL, pinned below its tip and
updated with `--depth 1`, deletes. The existing unpushed-commit case keeps the
refusal.

## F2. A nested repository's folder lost its added color in the tree

Medium · Requirements · Fix · `cmd/ox/web/src/FileTree.tsx:187`

**File tree** colors each changed entry and each folder above one. A folder row
takes its color from `folderStatus`, which `statuses` in `diff.ts` builds only
from the folders above each changed path. Before this change an untracked
nested repository was listed as `sub/nested/`, so the `sub/nested` folder row
was colored added. Now it is listed as `sub/nested`, a changed entry at the
folder's own path, so the folder row has no status and shows uncolored, while
Changes lists it as added. A staged submodule (`inner` in `TestListChanges`)
already shows the same way.

### Evidence

Traced from the source: `statuses` sets `folders` for each prefix ending before
a `/` in `file.path` (`diff.ts:25`). `sub/nested/` yields `sub/nested` and
`sub`; `sub/nested` yields only `sub`. `FolderRow` reads
`folderStatus(props.path)` alone.

### Action

Color a folder row by a changed entry at its own path when it has one: in
`FolderRow`, `data-status` takes `folderStatus(path) ?? fileStatus(path)`. This
covers nested repositories and submodules alike. No spec can assert the color
(`cmd/ox/web/AGENTS.md`); the user judges it in the Files panel.

## Checks run

- `make test`: passed (lint, Go with the race detector, Node suites).
- `npm --prefix cmd/ox/web run e2e -- session.spec.ts workspace.spec.ts`: 278
  passed, including the new detached-`HEAD` spec and the existing branch specs.
- `make live`: skipped; the change does not alter how Ox drives Claude Code.

## Verification 1

Working tree on `show-detached-commit` at base `275a759`, after the fixes for
F1 and F2. `make test` passed (lint, Go with the race detector, Node suites).
The e2e run above stands: F2 changes only a folder row's color, which no spec
observes.

| ID | Status   | Evidence                                                                                                                                                                                                                                                                      |
| -- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | The check excludes `--tags` and the shallow file's commits. `TestWorktreeDelete` deletes a tag-pinned and a shallow-pinned submodule and still refuses a local commit; dropping either exclusion fails its case (each mutation run, then reverted). |
| F2 | Resolved | `FolderRow` colors by `folderStatus(path) ?? fileStatus(path)`.                                                                                                                                                                                                       |

No new findings.

## Verdict

`Ready to commit`: F1 and F2 resolved.
