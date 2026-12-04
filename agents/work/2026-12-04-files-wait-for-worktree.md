# Files wait for the session's first checkout implementation

[Plan](../plans/2026-12-04-files-wait-for-worktree.md)

Both file methods validate parameters, then run the filesystem operation and
queue its reply on the owning session goroutine through `onSession`. They wait
for the first startup operation rather than reading the unpublished checkout,
refuse a deletion in progress, and never start or restore a session. The
filesystem helpers and path boundaries are unchanged. No new state or
coordination machinery is needed. Protocol and architecture documentation
record the new ordering; functional requirements are unchanged.

`TestWorktreeFilesDuringCheckout` gates the first input with a channel and
uses `synctest.Wait` to verify both file requests remain unanswered while the
checkout is held. A parked session can still answer a listing; releasing the
gate produces the committed directory entries and file text. The repository
and store are prepared before the bubble; the server opens inside it so the
loaded parked session's goroutine participates in the same bubble (a reply
channel created in a bubble cannot be used by a goroutine outside it).
`worktreeServer` registers its Close in the bubble, and the gate is released
before cleanup even on test failure. The existing checkout failure and deletion
tests now check file RPC outcomes as well.

## Verification

- `go test -race ./internal/server -run '^TestWorktreeFilesDuringCheckout$' -v -count=1 -timeout 30s` passed.
- `make docs` formatted one file; `git diff --check` passed.
- `make test` passed: formatting, module/fix diffs and lint (0 issues), all Go
  race tests (including `internal/server`, 79.610s), and all 20 Node stack
  tests (0 failures, 0 skips).
- Live harness, client, bundle, and UI checks cannot observe this server-only
  ordering beyond the protocol tests; skipped as planned.
