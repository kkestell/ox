# Recoverable child creation

## Scope and coverage

Reviewed the staged changes for
`.agents/plans/2026-12-10-002-recoverable-child-creation.md`, including the
creation and publication path, MCP dispatch and response, session ownership,
archive and pause state, the tool catalog and descriptions, tests, and the web
client's tool presentation and guides. Checked the plan against the state
ownership rules in `docs/dev/architecture.md` and the client conventions in
`docs/dev/web-client.md`.

Gaps:

- Did not run live harness tests; the implementation changes the shared MCP
  catalog and server, not a harness adapter.
- Did not repeat Work's web tests or visual verification; review fixes touch
  only Go code, tests, and their tool-schema fixture.

## Summary

| ID | Severity | Category      | Fix   | Title                                                       |
| -- | -------- | ------------- | ----- | ----------------------------------------------------------- |
| F1 | Medium   | Testing       | Fixed | Inventory independence from a blocked child was not tested  |
| F2 | Low      | Documentation | Fixed | Tool descriptions omit recovered child IDs                 |

## F1. Inventory independence from a blocked child was not tested

Medium · Testing · Fixed · `internal/server/mcp_test.go:36`

The plan requires that the parent's child inventory not wait on the children's
own goroutines. The interrupted-creation test holds an unpublished child's
launch open, then releases it before the inventory can see it. All other child
inventory assertions read children whose goroutines can answer. A regression
that posts to every listed child in addition to posting to the parent could
therefore delay recovery without failing those assertions.

### Evidence

`list_children` currently reads published fields under `Server.mu`, so it has
no such wait. `TestListSessionsReadsEachSessionFromItsOwner` already blocks a
published session's goroutine while it answers `list_sessions`, but did not
exercise `list_children` during that block.

### Fix

Make the gated session in that existing test a child of the caller. Once its
snapshot is blocked, call `list_children` and assert the child's exact
published entry before releasing its goroutine. The assertion covers the
required independence without another harness mock or standalone test.

## F2. Tool descriptions omit recovered child IDs

Low · Documentation · Fixed · `internal/server/mcp.go:227`, `:245`, `:259`

The recovery instructions tell a model to read a child it finds by name.
However, `read_session` describes IDs only from `list_sessions`, which excludes
archived children. Likewise, `unarchive_session` describes only an ID
previously passed to `archive_session`. The new recovery path makes both calls
available without those earlier calls. The `archive_session` description also
omits the default filtering of archived children from `list_children`.

### Fix

Name `list_children` as an ID source for reading and unarchiving a child, and
explain the archive filtering in the archive tool description. Regenerate the
MCP tool-schema fixture. No permission or behavior changes are needed.

## Checks run

- `go test ./internal/server -run '^(TestListSessionsReadsEachSessionFromItsOwner|TestFixtures)$' -update -timeout 40s` — passed and regenerated the tool fixture.
- `make test-go` — formatting, dependency and lint checks, and the full
  race-enabled Go suite passed.
- `git diff --cached --check` — passed.

## Verdict

The implementation serializes inventory behind the parent's creation,
identifies archived and paused children without waking them, and preserves the
first message on a duplicate-name refusal. F1 strengthens the guarantee that
inventory needs no response from a child; F2 makes the recovery guidance
consistent with the tools that can act on the recovered IDs. Both are fixed.
The staged change is ready to commit.
