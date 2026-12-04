# Review: Files wait for the session's first checkout

## Scope and coverage

Base and HEAD: `e09f669b1d365c9637a2c90cf827a10d0ed95d8f`. Reviewed the uncommitted changes to `internal/server/files.go`, `internal/server/methods_test.go`, `internal/server/worktree_test.go`, `docs/architecture.md`, and `docs/protocol.md` against the [plan](../plans/2026-12-04-files-wait-for-worktree.md) and [work log](../work/2026-12-04-files-wait-for-worktree.md).

- **Intent and requirements:** File tree, Viewing a file, Worktrees, Every request settles, Lost connection, and Independent sessions. No change to functional requirements. Both valid file requests wait for the first operation of the new session and read the directory as it exists after that operation, with normal filesystem errors on failed checkout. Neither starts a parked session nor restores an archived worktree.
- **Ownership and construction:** `createTopLevel` publishes and posts its first operation under `Server.mu`. `onSession` must acquire that lock before posting, and `run` executes the first operation before receiving another. `deliverFirst` calls `startForInput`, whose `runDirectory` completes checkout and inclusion before starting the harness. Child creation launches before publication; loaded sessions already start parked. These paths share the same file handlers, and no readiness state is needed. Later sends and top-level archives run on the same goroutine as the file reads. `destroy` sets `deleting` before launching asynchronous removal, and only `finishDelete` clears it on failure or ends the session on success. Both handlers refuse while it is set. A child's directory may disappear during its ancestor's archive, as the plan allows.
- **Settling and process I/O:** `onSession` handles shutdown, absent sessions, and a session ending before accepting the operation; accepted reads queue exactly one reply. The connection's writer is independent and each request posts off the server lock. No new synchronization with harness events or clients; startup does not wait for an initialization response before returning to the loop. The unchanged client tracks requests by ID, clears them on selection changes, and preserves its existing reconnect behavior.
- **Boundaries and correctness:** Parameter decoding, local path validation, `os.OpenRoot`, file type and size restrictions, text validation, and success and error payloads remain intact. File methods share the deletion check, with no new privileged operation or path source.
- **Tests:** The regression gates the published session's first operation before any checkout, uses `synctest.Wait` to observe both pending file requests without sleeps, checks independent access to a parked session, and asserts real checkout results after release. Cleanup releases the gate even on failure. Existing creation-failure and deletion tests check the added refusal/error behaviors. Existing file tests retain path and content coverage.
- **Documentation and simplicity:** The protocol owns the shared ordering and deletion rule, and architecture links to it while explaining the owner. No new state, timers, locks, or retries. No requirement edits.

Read open `bug` issues before review. #374 concerns repository registration reads during another checkout, which this change does not alter; #33 concerns a harness not reading its stdin, which this change does not resolve. Neither is reopened here. No material coverage gaps for the planned change.

## Summary

No findings.

## Checks run

Taken from the implementing session's work log, not repeated:

- `go test -race ./internal/server -run '^TestWorktreeFilesDuringCheckout$' -v -count=1 -timeout 30s` passed.
- `make docs` and `git diff --check` passed.
- `make test` passed, including the Go race suite, lint, and Node stack tests.

Live harness, Mac and iPhone app, and bundle checks cannot observe a different behavior than the server protocol tests for this server-only change; skipped as planned.

## Verdict

Ready to commit.
