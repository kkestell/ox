# Git edge cases in Changes and delete

## Goal

Three Git states break Changes or delete in normal use (#261):

- **F7.** On a detached `HEAD`, from a stopped rebase or a checked-out tag or
  commit, `workspace/list_changes` returns no branch. The Files panel's summary
  row shows the totals alone, and the composer's status line drops its whole
  button, totals and the way into Changes with it. After this change the
  listing always names what `HEAD` is, the branch or the short hash of its
  commit. Both places show it with its icon (lucide `git-branch` or
  `git-commit`), and the composer's button shows whenever the listing does.
- **F8.** A worktree session whose submodules are checked out passes Ox's clean
  check and then fails to delete, because unforced `git worktree remove`
  refuses any worktree with submodules. After this change it deletes, unless a
  submodule holds commits found nowhere else, which forced removal would
  destroy.
- **F11.** An untracked Git repository inside the directory, such as one cloned
  into the workspace, shows in Changes as a nameless file under its folder
  whose Open button opens a failing tab. After this change it shows as one
  entry named for its folder, without a diff.

Findings
[F7](../audits/2026-11-29-ox-X8McPQUE3o2.md#f7-a-detached-head-hides-the-branch-and-totals-under-the-composer),
[F8](../audits/2026-11-29-ox-X8McPQUE3o2.md#f8-a-worktree-with-checked-out-submodules-cannot-be-deleted),
and
[F11](../audits/2026-11-29-ox-X8McPQUE3o2.md#f11-an-untracked-nested-repository-shows-in-changes-without-a-name).
The pull request closes #261.

## Related code

- `internal/server/changes.go:18` — `changes`, the result type, with
  `Branch string` omitted when empty.
- `internal/server/changes.go:75` — `listChanges` reads
  `git branch --show-current`, whose stderr is also how it detects a directory
  outside a repository; `:86` and `:118`–`:121` turn each untracked path,
  `sub/` for a nested repository, into an `untrackedFile` entry.
- `internal/server/worktree.go:240` — `removeWorktree`: the branch check, the
  clean check at `:270` (which already covers submodule content with
  `--ignore-submodules=none`), and the unforced remove at `:288`–`:290`.
- `internal/server/changes_test.go:164`, `:237`, `:302` — `result.Branch`
  assertions; `:226`–`:229` — the staged nested repository `inner`, listed as
  a submodule.
- `internal/server/worktree_test.go:531` — `TestWorktreeDelete`.
- `cmd/ox/web/src/protocol.ts:87` — `Changes = { branch?: string; files }`.
- `cmd/ox/web/src/FileTree.tsx:98` — the summary row, branch shown only when
  present.
- `cmd/ox/web/src/SessionView.tsx:236` — the status-line button, wrapped in
  `<Show when={changes()?.branch}>`.
- `cmd/ox/web/src/style.css:218`, `:681`–`:687`, `:903`, `:1004` — the
  `git-branch` icon class and the `.branch` styles of both places.
- `cmd/ox/web/src/Changes.tsx:107` — `FileCard`, which names a card after the
  path's last slash.

## Decisions

- **`head` replaces `branch` (F7).** The listing's `branch` becomes a required
  `head`: `{"type":"branch","name":"main"}` or
  `{"type":"commit","name":"a1b2c3d"}`. Inside a repository `HEAD` is always
  one of the two: an unborn `HEAD` is a branch with no commits
  (`git branch --show-current` prints it; checked), and a detached `HEAD`
  always points at a commit. So every listing has a `head`, and no reader
  checks for its absence or for both at once. `type` follows the protocol's
  existing discriminator name.
- **Construction (F7).** One value holds what `HEAD` is, built in one place in
  `listChanges`. Go:
  `type head struct { Type string \`json:"type"\`; Name string \`json:"name"\` }`,
  `Type` set only to `branch` or `commit`. TypeScript:
  `type Head = { type: "branch" | "commit"; name: string }`. The icon class is
  `git-${type}` and the label is `name`, so the two views share no other
  conditional. The composer button and the tree's label span take the class
  `head` in place of `branch`, since they may show a commit.
- **Reading the commit (F7).** `listChanges` keeps `git branch --show-current`
  first, which still detects a directory outside a repository. When it prints
  nothing, `git rev-parse --short HEAD` gives Git's unique abbreviation,
  honoring `core.abbrev`. A `HEAD` that moves between the two calls is caught
  by the next poll.
- **Forced removal (F8).** `removeWorktree` removes with `--force` once Ox's
  own checks pass. Ox's clean check already counts untracked files whatever
  `status.showUntrackedFiles` says, and sees uncommitted and untracked content
  inside submodules; the session's process has exited before removal starts
  (`session.go:403`–`:414`), so nothing writes between check and removal.
  Single `--force` still refuses a locked worktree.
- **Submodule commits (F8).** A worktree's submodules keep their repositories
  in the worktree's own admin folder (`.git/worktrees/<name>/modules/`), which
  removal deletes. A commit made inside a submodule and recorded by the
  session's branch leaves the clean check passing, and forced removal then
  destroys it (reproduced: the commit is gone after removal). Before removing,
  `removeWorktree` runs
  `git -C <root> submodule foreach --quiet --recursive 'git rev-list -n1 HEAD --not --remotes'`
  and refuses with `worktree has submodule commits that are not pushed` when it
  prints anything (probed: empty on a fresh checkout, the commit's hash after a
  local commit). See Check your assumptions, 2.
- **Nested repository (F11).** An untracked path ending in `/` is a nested
  repository, the only directory `ls-files --others` lists without
  `--directory`. `listChanges` lists it as one entry: its path without the
  slash, status `added`, no counts, and the reason
  `folder is a Git repository`. This is how `git status` shows it, as one
  line, and it leaves the totals alone. The page needs no change: the card is
  named for the folder and shows the reason. Its Open button opens the folder
  path in the file view, which shows the file view's error, as it already does
  for a staged submodule. See Check your assumptions, 3.
- **Requirements.** **Changes view**: both places show the branch or commit
  with the totals; the listing is the page's existing poll, so in-flight,
  reconnect, navigation, and second-page behavior are unchanged, and outside a
  repository neither place shows, as now. **Deleting a session**: a worktree
  with checked-out submodules deletes, as the requirement already says; the new
  refusal changes its text (below). The delete runs in the existing deletion
  goroutine, which adds one git call; its error reaches the page as the other
  refusals do.

## Check your assumptions

1. **Changes view names the commit.**
   - **Plan:** On a detached checkout, such as mid-rebase, the top of the file
     tree and the line under the composer show the commit's short hash with a
     commit icon where the branch would be, and the totals stay under the
     composer. The requirement's text changes as under Requirement changes.
   - **Alternative:** Keep the requirement's wording and treat this as a fix.
     It costs nothing now, but leaves the detached case unstated, so a later
     change could drop it without breaking a requirement.
2. **Delete refuses a worktree whose submodule has commits found nowhere
   else.**
   - **Plan:** A worktree session with checked-out submodules now deletes. If
     the agent committed inside a submodule and those commits are not on the
     submodule's remote, delete refuses and says so, since deleting would
     destroy them. The requirement gains this refusal.
   - **Alternative:** Delete anyway. One less refusal, but those submodule
     commits are lost, and the session's kept branch then points at a commit
     no repository holds.
3. **A repository cloned inside the workspace shows as one entry.**
   - **Plan:** Changes lists it as one added entry named for its folder, with
     a note that the folder is a Git repository and no diff; the totals do not
     count it.
   - **Alternative:** Leave it out of Changes. Slightly less code, but a
     folder Git would offer to add disappears from the list.

## Test plan

- Detached `HEAD` names its commit; server; `TestListChanges` in
  `internal/server/changes_test.go`. After the workspace assertions at `:237`,
  `git -C repo checkout -q --detach` and assert the workspace's `head` is
  `{commit, <git rev-parse --short HEAD>}`. The three `result.Branch`
  assertions become `result.Head` with type `branch`; the no-commits case at
  `:302` asserts `{branch, main}`.
- Untracked nested repository is one entry; server; the same test's workspace
  section: beside `inner` (`:226`), a second repository `nested` with one
  commit, left untracked, and the `want` list gains
  `{Path: "nested", Status: "added", Reason: "folder is a Git repository"}`.
- Detached `HEAD` shows the commit and totals under the composer and in the
  tree; e2e; a new test in `cmd/ox/web/e2e/session.spec.ts` beside `:1901`:
  `gitRepo`, `git checkout --detach`, edit `committed.txt`; the composer's
  button named `<hash> +2 −1` is visible and opens the Changes tab, and the
  Files panel's summary row has the same name. No existing test detaches
  `HEAD`.
- Submodules and delete; server; `TestWorktreeDelete` in
  `internal/server/worktree_test.go`. Before the final clean delete, add a
  submodule from a second local repository in the worktree
  (`-c protocol.file.allow=always submodule add`) and commit it. Then: an
  untracked file inside the submodule refuses with
  `worktree has uncommitted changes`; a commit inside the submodule recorded
  by the worktree's branch refuses with
  `worktree has submodule commits that are not pushed`; after pushing that
  commit to the submodule's origin, the delete succeeds and the folder is
  gone.
- Existing branch specs in `session.spec.ts` and `workspace.spec.ts` pass
  unchanged; their accessible names do not change.

## Implementation plan

1. `internal/server/changes.go`: add `head`, replace `Branch` with
   `Head head \`json:"head"\``, and build it in `listChanges` from
   `branch --show-current`, falling back to `rev-parse --short HEAD`. In the
   untracked loop, list a path ending in `/` as the nested-repository entry
   with `errNestedRepository` (`folder is a Git repository`). Update the type
   and function comments.
2. `internal/server/worktree.go`: in `removeWorktree`'s registered-and-present
   case, after the clean check, the submodule-commit check; remove with
   `--force`. Replace the comment at `:288` with the reason forcing is safe:
   Ox's checks passed and the process has exited. Update the function comment.
3. `internal/server/changes_test.go`, `internal/server/worktree_test.go`: the
   cases above.
4. `cmd/ox/web/src/protocol.ts`: add `Head`; replace `branch?` with
   `head: Head`.
5. `cmd/ox/web/src/FileTree.tsx`: render `head` unconditionally in the summary
   row, icon `git-${head.type}`, label `head.name`, class `head`. Update the
   component comment.
6. `cmd/ox/web/src/SessionView.tsx`: show the status-line button whenever
   `changes()` exists, with the same icon and label. Update the component
   comment.
7. `cmd/ox/web/src/style.css`: add
   `.git-commit { --icon: url(lucide-static/icons/git-commit.svg); }` beside
   `.git-branch`; rename the `.branch` selectors at `:681`–`:687`, `:903`, and
   `:1004` to `.head`.
8. `cmd/ox/web/e2e/session.spec.ts`: the new spec.
9. `docs/protocol.md`, `docs/functional-requirements.md`: as below.

## Requirement changes

- **Changed:** **Changes view.**
  - Old: "The top of the file tree shows the branch and the total lines added
    and removed across every file … Under the composer, a session shows the
    same branch and totals, and clicking them opens the Changes tab too."
  - New: "The top of the file tree shows the branch, or the commit when no
    branch is checked out, and the total lines added and removed across every
    file … Under the composer, a session shows the same branch or commit and
    totals, and clicking them opens the Changes tab too." The rest is
    unchanged.
- **Changed:** **Deleting a session.**
  - Old: "A session whose worktree has uncommitted changes or untracked files,
    or whose worktree is on no branch, is not deleted, and the error says why;"
  - New: "A session whose worktree has uncommitted changes or untracked files,
    has a submodule with commits that are not pushed, or is on no branch, is
    not deleted, and the error says why;" The rest is unchanged.

## Documentation updates

- `docs/protocol.md`, `workspace/list_changes`: replace the `branch` sentence
  with `head`, its two types, and that it is always present; add that an
  untracked Git repository inside the directory shows as one added entry at
  its folder's path; add `folder is a Git repository` to `reason`'s values;
  update the example result to `"head":{"type":"branch","name":"ox/abc"}`.
- `docs/protocol.md:613`, `session/destroy`'s errors: add
  `worktree has submodule commits that are not pushed`.
