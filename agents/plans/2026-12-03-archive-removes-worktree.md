# Archive removes a worktree, and start makes it again

## Goal

Only Delete removes a session's worktree, and Delete also erases the session's
history, so users archive instead and worktrees pile up. A worktree folder
removed outside Ox leaves its session refusing to start for good.

When done:

- Archiving a top-level worktree session removes its worktree folder and keeps
  its branch. Its children, archived with it, share that folder. A child
  archived on its own leaves the folder.
- Archive refuses a worktree that Delete's checks refuse, with the reason. Ox.app
  then asks whether to archive anyway and discard the work; yes archives with
  `discard_changes`, which removes the folder without the checks.
- A session that works in a worktree whose folder is gone makes the worktree
  again from its branch at the same path when it starts, with the
  `.worktreeinclude` files, or, when the branch is gone too, runs in the
  workspace directory.

## Related code

- `internal/server/archive.go` — `hold` and `archive`: the family walk on the
  target's goroutine, the free check, flags, and stops. Gains the worktree check
  and removal.
- `internal/server/worktree.go` — `addWorktree`, `removeWorktree` (Delete's
  checks, then a forced `git worktree remove`), `copyWorktreeInclude`,
  `worktreeGit`. Gains the restore and splits the checks out.
- `internal/server/session.go:305` — `start`, which refuses a missing
  directory and passes `sess.directory` to the harness.
- `internal/server/session.go:371` — `destroy`, the model for waiting on
  `exiting` before a removal.
- `internal/server/methods.go:615` — `archiveSession`, `unarchiveSession`, and
  the error codes.
- `internal/server/mcp.go:174`, `:622`, `:651` — the `archive_session` and
  `unarchive_session` tools.
- `internal/server/server.go:290` — `topLocked`.
- `apple/Sources/OxKit/Wire.swift` — `Request.sessionArchive`, `Reply`,
  `RPCError`.
- `apple/Sources/OxKit/Store.swift:133`, `:964`, `:996`, `:1244` —
  `Confirmation`, `archive`, `confirm`, and action replies.
- `apple/Sources/Ox/ContentView.swift:40`, `:135` — the confirmation dialog.
- `internal/server/lifecycle_test.go`, `internal/server/worktree_test.go` —
  the lifecycle model's archive and git predictions, and the worktree tests.

## Decisions

- **Who removes.** `archive` removes the worktree only when the target is
  top-level and has a `worktree`. An archive of a child, at any depth, never
  touches a folder. Re-archiving an archived top-level family (which the
  protocol allows) removes a folder still present, as any archive does.
- **Order of archive, on the target's goroutine:**
  1. Hold the descendants and check that all are free, as today.
  2. Without `discard_changes`, run Delete's checks on the worktree
     (`unsavedWork`, below). A failure refuses the archive: holds are released
     unchanged and nothing stops.
  3. Set the archived flags, stop the target's agent, release the descendants
     to stop theirs. Each released descendant hands back a copy of its
     `exiting` through its hold.
  4. Wait on every `Reaped` channel from the target's `exiting` and the
     descendants', then `removeWorktree`, forced with `discard_changes`.
  5. Reply. A removal failure is the reply's error; the family stays archived.
  The check runs in step 2, before anything stops, so a refusal leaves a
  running background task alone. `removeWorktree` in step 4 checks again
  without `discard_changes`, so work written between the two checks is never
  forced away: the archive then succeeds, the folder stays, and the reply
  carries the unsaved-work error, which Ox.app answers with the same
  confirmation, and an archive with `discard_changes` of the archived family
  removes it.
- **Unarchive runs on the target's goroutine.** `session/unarchive` and
  `unarchive_session` post to the target and take `Server.mu` there, replying
  under it as today. An archive holds the top-level goroutine until its removal
  ends, and every family member's unarchive goes through that goroutine (a
  descendant's is refused while its parent is archived), so no member can be
  unarchived and started in the folder while it is being removed. This replaces
  any `removing` flag.
- **Unsaved-work error.** `unsavedWork(root) error`, split out of
  `removeWorktree`, returns `&codedError{worktreeUnsaved, ...}` with the three
  existing messages (`worktree has uncommitted changes`, `worktree has submodule
  commits that are not pushed`, `worktree HEAD is not on a branch`).
  `worktreeUnsaved = -32004`. Delete returns the same code. It takes
  `worktreeGit` and runs only while the folder is present and registered.
  `removeWorktree(sessionID, workspace, root string, discard bool)` skips it
  when `discard` is set; Delete passes `false`.
- **`discard_changes`.** An optional boolean on `session/archive`. The
  `archive_session` tool does not take it: an agent's archive of a worktree
  with unsaved work is refused with the reason, and only the user discards.
- **Restore on start.** `start` resolves the directory to run in:
  - The session's worktree root is its top-level session's `worktree` when the
    session's `directory` is within it (a child that a `dir` put elsewhere has
    none). It is read under `Server.mu` with `topLocked`.
  - With a root, `restoreWorktree(sessionID, workspace, root) (bool, error)`
    runs under `worktreeGit`. A present folder returns true. Otherwise, with the
    branch `worktreeBranch(root)` gone (`git rev-parse --verify -q
    refs/heads/<branch>` exits 1), it returns false. Otherwise it clears a
    stale registration of `root` the way `removeWorktree` does for a registered
    missing folder (make the parent, `git worktree remove --force`), runs
    `git -c core.hooksPath=/dev/null -C <workspace> worktree add <root>
    <branch>`, and copies `.worktreeinclude` with `copyWorktreeInclude`, its
    top from `git rev-parse --show-toplevel`. A failed copy runs `git worktree
    remove --force <root>` (the branch stays) and returns the error. It logs
    the restore by session ID.
  - False runs the harness in `sess.workspace`. True, or no root, runs it in
    `sess.directory`, which must exist as today.
  - The fallback is derived on every start, not stored: `directory` and
    `worktree` stay fixed at creation, so the session list, Files, and the
    ownership checks are unchanged, and a branch that reappears is used again.
- **Rebuilding happens once.** A parent and child starting together both call
  `restoreWorktree`; `worktreeGit` serializes them, and the second finds the
  folder present. The decision comes from the worktree's own state, read under
  the lock that guards it, rather than a post to the top-level goroutine, which
  could deadlock with an archive holding the child.
- **Requirements.**
  - *Archiving a session:* Ox.app's archive stays a single action for a clean
    worktree. A refusal with `-32004` becomes a confirmation, not a failure
    alert. The archive reply now arrives after the processes exit and the
    folder is gone (bounded by the 10-second kill); the row shows its request
    in flight meanwhile. A reply lost to a reconnect leaves `oxd`'s state, which
    the reconnect reads. A second client archiving the same family runs after
    the first on the same goroutine and finds it archived.
  - *Deleting a session:* unchanged behavior, new error code.
  - *Working directory:* changed as below.
  - *Archived sessions:* an archived worktree session's Files shows its folder
    is gone, as for any missing directory.
- **Settling.** The new wait in archive is on `Reaped`, which closes when the
  processes exit; Stop kills after ten seconds. Git commands end on their own.
- **Ownership.** No new state. The worktree folder is owned by its top-level
  session's goroutine for removal, and by `worktreeGit` for restore; the
  unarchive move is what makes the two not overlap. The top-level goroutine is
  busy for the reap and the removal; its requests wait that long.
- **Claude Code.** Claude resumes a conversation by ID from a directory other
  than the one it started in, even after that directory is deleted (checked
  live on 2.1.336 with Haiku: `--resume` from a second folder recalled the
  first turn). So the workspace fallback keeps the conversation. Ur keeps its
  conversation under Ox's own directory, by session ID. The result goes into
  `docs/harnesses/claude-code.md`.
- **Trust boundaries.** Restore writes only at the session's own stored
  `worktree` path and its own `ox/` branch, as creation does.

## Check your assumptions

1. **Sessions archived before this change keep their folders.**
   - **Plan:** The folders of sessions already archived stay until the user
     unarchives and archives each one again, or deletes it. Nothing runs on its
     own.
   - **Alternative:** `oxd` removes the clean folders of archived sessions when
     it starts. The 35 existing folders would go at once, at the cost of a git
     check of every archived worktree on every start.
2. **Agents cannot discard a worktree.**
   - **Plan:** A session archiving a session it started gets the refusal and
     its reason when the worktree has uncommitted work, and has no way to
     discard it; only the user can, from Ox.app.
   - **Alternative:** Agents can pass the same discard, which lets an
     orchestrator clean up on its own but lets it throw away work the user has
     not seen.
3. **Archiving a session (changed).** Old:
   > While a session and every session beneath it are idle, idle with
   > background work running, or parked, the user can archive it from its menu
   > without confirmation, which archives the sessions beneath it too and stops
   > their agents' processes, schedules, and background tasks. Unarchiving a
   > session unarchives the sessions beneath it; a child can be archived
   > without its parent, but not unarchived while its parent is archived.

   New: the text under Requirement changes.
4. **Working directory (changed).** Old:
   > Claude works in the session's directory: the workspace directory, its copy
   > in the session's worktree, or for a child session, the directory it was
   > created in. A session whose directory no longer exists refuses to start,
   > and says so.

   New: the text under Requirement changes.
5. **The confirmation.**
   - **Plan:** A refused archive shows "Archive “<session>” anyway?" with the
     reason ("The worktree has uncommitted changes.") and "Archiving deletes
     the worktree and this work. You can’t undo this action.", with a
     destructive Archive button and Cancel, in the same dialog Delete uses.
   - **Alternative:** An alert with the reason only, leaving the user to clean
     the worktree by hand before archiving.

## Test plan

- Archiving a clean top-level worktree session removes its folder, keeps its
  branch, and archives its child; archiving a child alone leaves the folder
  (server). New `TestWorktreeArchive` in `worktree_test.go`, beside
  `TestWorktreeDelete`, since no worktree test archives.
- Archive of a worktree with an untracked file returns `-32004` `worktree has
  uncommitted changes`, archives nothing, and leaves the file; the same archive
  with `discard_changes` archives and removes the folder (server).
  `TestWorktreeArchive`.
- Unarchiving and sending to an archived worktree session makes the worktree
  again on the same branch at the same path, with a `.worktreeinclude` file,
  and the fake harness runs there (server). `TestWorktreeArchive`.
- A session whose folder was removed by hand starts in the made-again worktree;
  with the branch also deleted, it starts in the workspace directory (server).
  Replace the "no longer exists" assertion in
  `TestWorktreeDeleteAfterRemovedByHand`.
- A parent and child sent prompts at once after the folder is removed both
  start, and git registers one worktree (server). `TestWorktreeArchive`.
- Delete's unsaved-work refusals return `-32004` (server). Update the code
  checks in `TestWorktreeDelete`.
- The lifecycle model: add an `archive dirty` action; its `refusal` predicts
  `worktree has uncommitted changes` for an archive of a dirty top-level
  worktree session; `check` expects a worktree registered only while its
  folder is present: an accepted archive of its top-level session removes it,
  and a start of that session or a child in it makes it again (server).
  `lifecycle_test.go`.
- `archive_session` on a started worktree session with an untracked file
  returns the reason and archives nothing (server). `TestArchive` in
  `mcp_test.go`.
- An archive reply with `-32004` sets the archive confirmation with the reason
  and no failure; confirming sends `session/archive` with `discard_changes`;
  any other archive failure still sets `failure` (Ox.app).
  `StoreTests.swift`, beside the destroy confirmation test at line 2043.
- `-32004` decodes to the unsaved-work reply (Ox.app). `WireTests.swift`.
- Live: none. The resume-from-another-directory fact is recorded from the probe
  above; Ox's flags for `--resume` are unchanged.

## Implementation plan

1. `internal/server/worktree.go`: split `unsavedWork` out of `removeWorktree`
   with the coded error; add the `discard` parameter; add `restoreWorktree`,
   sharing the stale-registration step with `removeWorktree`.
2. `internal/server/methods.go`: add `worktreeUnsaved = -32004`; read
   `discard_changes` in `archiveSession`; post `unarchiveSession` to the
   target, replying under `Server.mu` there.
3. `internal/server/archive.go`: `hold` hands back the descendant's `exiting`
   after it stops; `archive(discardChanges bool)` follows the order in
   Decisions.
4. `internal/server/session.go`: `start` resolves the directory as in
   Decisions and passes it as `agent.Options.Workspace`; `destroy` passes
   `false` to `removeWorktree`.
5. `internal/server/mcp.go`: `archiveSessionTool` calls `archive(false)` and
   reports the unsaved-work reason; `unarchiveSessionTool` posts to the target;
   update `archive_session`'s description: archiving a top-level worktree
   session removes its worktree folder and keeps its branch, and a worktree with
   uncommitted work is refused with the reason.
6. Server tests above.
7. `apple/Sources/OxKit/Wire.swift`: `sessionArchive(String, discardChanges:
   Bool)`, sending `discard_changes` only when true; `RPCError` decodes `code`;
   a `Reply.unsavedWork(String)` for `-32004`.
8. `apple/Sources/OxKit/Store.swift`: `Confirmation.archive(String, reason:
   String)`; an `.archive` action's `.unsavedWork` reply sets it; `confirm`
   sends the archive with `discardChanges: true` when `canArchive` still holds;
   an `.unsavedWork` reply to any other action sets `failure` as before.
9. `apple/Sources/Ox/ContentView.swift`: the dialog's title, message, and
   destructive Archive button for `.archive`, as in Check your assumptions 5,
   with oxd's reason capitalized and ending in a period.
10. Ox.app tests above.
11. Docs below.

## Requirement changes

- **Changed:** **Archiving a session.** New:

  > - **Archiving a session.** While a session and every session beneath it are
  >   idle, idle with background work running, or parked, the user can archive
  >   it from its menu, which archives the sessions beneath it too and stops
  >   their agents' processes, schedules, and background tasks. Archiving a
  >   top-level worktree session removes its worktree folder and keeps its
  >   branch; a child archived on its own leaves the folder. A worktree that
  >   Deleting a session would refuse is not archived, and the error says why;
  >   the user can then archive it anyway, after confirming that the work will
  >   be lost. Unarchiving a session unarchives the sessions beneath it; a child
  >   can be archived without its parent, but not unarchived while its parent is
  >   archived.

- **Changed:** **Working directory.** New:

  > - **Working directory.** Claude works in the session's directory: the
  >   workspace directory, its copy in the session's worktree, or for a child
  >   session, the directory it was created in. When a session that works in a
  >   worktree starts and the worktree's folder is gone, Ox makes the worktree
  >   again from its branch, with the files `.worktreeinclude` lists, or, when
  >   the branch is gone too, runs the session in the workspace directory; the
  >   conversation continues either way. Any other session whose directory no
  >   longer exists refuses to start, and says so.

## Documentation updates

- `docs/protocol.md`: `session/archive` (`discard_changes`, the removal, the
  wait, `-32004`, a removal failure after archiving); `session/destroy`'s
  refusals return `-32004`; `session/send`'s missing-directory sentence (the
  restore and the fallback); `session/unarchive` waits for an archive in
  progress; the `archive_session` tool; `-32004` in the error code table.
- `docs/architecture.md`: Archiving (the check, the reap wait, the removal on
  the top-level goroutine); the Unarchive row of the state table (posts to the
  target's goroutine; Pin and Unpin keep the old row); the `worktreeGit` row
  (restores); Worktrees (restore on start and the workspace fallback).
- `docs/harnesses/claude-code.md`: `--resume` finds a conversation from a
  directory other than the one it started in, and after that directory is
  deleted (2.1.336).
