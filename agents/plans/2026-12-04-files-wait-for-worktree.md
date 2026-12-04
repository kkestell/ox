# Files wait for the session's first checkout

## Goal

Opening Files in a new worktree session currently races its first checkout: the
session is visible before its directory exists, so the first listing can fail
and stay failed after checkout finishes. Serve file requests after the session's
first startup operation, without delaying its publication or polling for its
directory in Ox.app.

## Related code

- `internal/server/create.go`: `createTopLevel` replies and publishes under
  `Server.mu`, starts the session goroutine, and hands it `deliverFirst` before
  releasing the lock. `deliverFirst` calls `startForInput`.
- `internal/server/session.go`: `start` calls `runDirectory`, which makes the
  worktree and copies `.worktreeinclude` files before launching the harness.
  `run` executes operations one at a time; `post` waits for acceptance or the
  session's end. `destroy` marks the session deleting before handing worktree
  removal to a separate goroutine.
- `internal/server/files.go`: `sessionDirectory` currently looks up an immutable
  directory under `Server.mu` and immediately returns it to its request
  goroutine. Neither that lookup nor the path validation waits for the checkout.
- `internal/server/methods.go`: `onSession` looks up membership and shutdown
  under `Server.mu`, releases it, then posts to the session; it replies with
  an error if the session cannot accept the operation.
- `apple/Sources/OxKit/Store.swift`: `fetch` sends each file request once and
  `applyFileReply` displays its result or error. It need not know the worktree's
  creation state.

## Decisions

- **Requirements:** File tree, Viewing a file, Worktrees, Every request settles,
  Lost connection, and Independent sessions. The existing requirements are
  correct. The first listing or file read waits for checkout and returns the
  same result as a later request would for the files then present. A failed
  checkout still leaves a normal filesystem error; the startup failure itself
  still appears in the transcript and returns the prompt. Parked sessions
  can serve files without starting a process. An archived session or a session
  whose directory was removed still serves what is present, or the normal
  filesystem error. File requests neither send prompts nor restore worktrees.
  The existing request IDs and client connection/selection handling apply to
  late replies, disconnects, reconnects and subsequent reads unchanged.
- **Construction and ownership:** Both file methods use `onSession`, with a
  common helper for path validation and the deletion refusal. The directory
  is immutable, but readiness of that directory depends on the session's
  startup operation. Since the first operation is handed to the goroutine
  under the same lock that admits requests to the published session, no file
  request can bypass it. File I/O and the response run on that goroutine,
  not under `Server.mu` or `worktreeGit`. No state, timer, lock, or retry is
  added. This also orders a top-level session's reads with its own archive
  and later starts. Deleting differs: removal runs off the goroutine, so
  refuse both methods with `errDeleting` when their operation sees
  `sess.deleting != nil`. Reads accepted before deletion run to completion
  before deletion starts. A failed deletion clears the flag as before.
- **Settling:** A valid request waits on the session's existing operation
  channel, including while startup is in progress. It ends when that
  operation is accepted and the filesystem call replies, or `onSession`
  refuses it because the session ended, is missing, or oxd is shutting down.
  No wait for a turn to end, for the harness to initialize, or for polling
  is introduced. Disk access affects only the requested session; independent
  sessions and clients remain able to work. Independent requests have no
  ordering guarantee beyond their execution on the owning goroutine. This
  is not a filesystem snapshot: external edits and a child's directory being
  removed by its ancestor's archive may still produce ordinary I/O errors.
- **Trust boundaries:** File request parameters retain their existing
  validation and the `os.OpenRoot` boundary, file type/size checks, encoding,
  and error codes. Read-only access is still confined to the session's
  directory on the Mac through the same client connections. The session
  lookup, not a client-supplied absolute directory, supplies that root.

## Check your assumptions

None.

## Test plan

- `internal/server/worktree_test.go`: new `TestWorktreeFilesDuringCheckout`.
  No existing test issues file requests before checkout. Use `gitRepo` and
  `worktreeServer` with the fake harness and a workspace at `sub`, which has
  the committed `file.txt` containing `committed\n`. For a deterministic gate
  before the checkout, use `testing/synctest.Test` and `createTopLevel`'s
  existing `first` callback: it runs on the newly published session's first
  operation; have it wait on a channel before returning the first input.
  This avoids adding production hooks or timing sleeps. Keep the session
  goroutine, gate, and request goroutines inside the bubble; make the repo and
  open the store/server before it. Do not start titling (pass an empty title
  prompt to `createTopLevel`). Check the published directory does not exist.
  Issue real `session/list_folder` (root) and `session/read_file` (`file.txt`)
  requests concurrently through the protocol handler (see `answer` in
  `methods_test.go`) with buffered response channels. `synctest.Wait` guarantees
  the requests have either blocked or replied while startup remains gated;
  neither should have replied. A request to another parked session in the
  existing workspace must succeed meanwhile. Release the gate, then assert
  that both original requests succeed with `file.txt` and its committed text.
  Close the server inside the bubble after releasing the gate, including on
  test failure. This tests actual first checkout and RPC results, not the
  implementation of the request routing. No git subprocess is running while
  `synctest.Wait` observes the closed gate.
- Extend `TestWorktreeCreationFails` in `worktree_test.go`: when a session's
  first checkout failed and left it parked with no worktree, a root list
  returns `-32000`; it does not start the agent or recreate the worktree.
- Extend `TestStartAndStopHoldUpNoOtherSession` in
  `internal/server/methods_test.go`: after the deleting session parks while
  its process is still held, both file methods return `-32000` with
  `session is being deleted`. After deletion, the same requests return
  `-32001` `session not found`. Use the existing gate and notifications.
- Existing `TestSessionFiles` already verifies both file methods on a parked
  session, invalid paths, absent sessions, symlinks, nonregular files, and
  file size/encoding restrictions. Keep its assertions.
- Run `make test`. No client, harness, or bundle code changes; this behavior
  is fully observed by server protocol tests. No live or app checks needed.

## Implementation plan

1. In `internal/server/files.go`, replace `sessionDirectory` with a helper
   `onSessionPath(reply, id, params, folder, op)`, with `op` taking the resolved
   directory and relative path. Keep `fileParams` decoding and the existing
   `filepath.IsLocal` predicate (empty path allowed only for a folder); reply
   and return on invalid parameters. After validation, use `s.onSession` with
   the decoded session ID. Inside its operation refuse `sess.deleting != nil`
   with `failure(id, errDeleting)`, otherwise call `op(sess.directory,
   input.Path)`. Do not look up membership in this helper separately or add
   a check that starts the session.
2. Make `listSessionFolder` and `readSessionFile` call the helper, with their
   existing filesystem operation and success/error reply inside the callback.
   Leave `listFolder` and `readFile` themselves unchanged. Update the handler
   comments to explain that the filesystem access follows the session's
   startup operation, off the server lock.
3. Add the regression and failure checks above. Run the server checks.

## Requirement changes

None.

## Documentation updates

- `docs/protocol.md`: in `session/list_folder` explain that file requests wait
  behind a session's first startup operation (including checkout), do not
  themselves start it, and refuse deletion in progress with `-32000`
  `session is being deleted`. Link to this shared rule from `session/read_file`.
- `docs/architecture.md`: under Sessions / Worktrees / Creation, record that
  both file methods access the directory on the session's goroutine, so they
  cannot run ahead of the first operation, and refuse while the deletion
  goroutine may remove the directory. Link to the protocol for the errors.
