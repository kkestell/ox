# Recover an interrupted child creation by name

## Goal

A parent whose `create_session` call was interrupted cannot tell whether the
child exists. The child is launched and published on the parent's goroutine
before the tool result is returned, so a harness that stopped reading the
result may already have a running child. Today the parent can only retry under
the same name, which is refused without naming the child, or under a new name,
which starts a second worker on the same scope. `list_sessions` lists the whole
workspace, without parent or name, and omits archived sessions.

When the work is done, the `(parent, name)` pair already unique among a
parent's children is how the parent recovers:

- A duplicate-name refusal names the existing child's session ID, state, and
  whether it is archived or paused.
- A new `list_children` tool lists the caller's own children compactly, finds
  one by name, and includes archived children on request or when looked up by
  name.
- `list_children` runs on the caller's goroutine, behind any `create_session`
  still in progress there, so it never reports a child absent that is about to
  be published.
- The tool instructions say an interrupted `create_session` has an unknown
  outcome and tell the model to look the name up before starting another.

The evidence and the settled design are section 2 of
`/Users/kyle/.local/share/ox/worktrees/eoHqaaiedje/.agents/audits/astra-orchestration-recommendations.md`,
with F4 and F11 of `sol-session-orchestration.md` beside it.

## Related code

- `internal/server/create.go:151` `addChild` — checks, launches, and publishes a
  child; runs on the parent's goroutine, called from `createSession`.
- `internal/server/create.go:210` `checkChildLocked` — refuses a duplicate name
  among all the parent's children, archived included, with `a child named %q
  already exists`.
- `internal/server/mcp.go:466` `createSession` — posts creation to the caller's
  goroutine and responds after publication.
- `internal/server/mcp.go:327` `listSessions` — the broad inventory; stays as
  is apart from its description.
- `internal/server/mcp.go:116` `sessionInstructions` and the `tools` table at
  `mcp.go:161`.
- `internal/server/server.go:312` `children` — the parent's children from
  `s.sessions`, unordered, archived included.
- `internal/server/session.go` — `state`, `archived`, `paused` are published
  fields readable under `s.mu`; `infoLocked` (`methods.go:439`) already reads
  them that way for `workspace/list`.
- `internal/server/title.go:48` `labelLocked` — a child's label is its title.
- `cmd/ox/web/src/toolInput.ts:46` — icon per Ox tool label.
- `internal/server/mcp_test.go` — `TestCreateSession`, `TestArchiveTools`,
  `sendGateAgent` (`:585`), and the gating pattern in
  `TestStartHoldsUpNoOtherSession`.

## Decisions

- **One new tool, `list_children`.** Arguments: optional `name` and optional
  boolean `include_archived`. It returns a JSON array, oldest first, of entries
  with `session_id`, `name`, `label`, `state`, `archived` (omitted when false),
  and `paused` (omitted when false). Without `name`, it lists the caller's
  children, leaving out archived ones unless `include_archived` is true. With
  `name`, it returns the one child with that name, archived or not, or `[]`.
  A name lookup always includes archived children because the name stays taken
  by an archived child, and recovery must find what blocks the name. A bad
  `name` (fails `childName`) is refused with the existing `create_session`
  name error. Only direct children are listed; grandchildren are their
  parent's to list.
- **Serialization comes from the parent's goroutine.** `list_children` posts
  to the caller's goroutine and reads under `s.mu` there. Every child is
  created on its parent's goroutine and is published before that operation
  returns, so a lookup sees either no creation started or the published child.
  No pending-creation record is needed.
- **No posts to the children.** State, archived, and paused are the published
  values guarded by `s.mu`, as `workspace/list` reads them. A slow or starting
  child cannot hold up the parent's inventory, which `list_sessions`, posting
  to each session, does not guarantee.
- **Order.** Sort `children` results by `createdAt` in the tool; `children`
  keeps returning the map's order for its existing callers.
- **The refusal names the existing child.** `checkChildLocked` returns
  `a child named "<name>" already exists: session <id>, <state>` followed by
  `, archived` and `, paused` when they hold, e.g.
  `a child named "kid" already exists: session abc…, parked, archived`. It
  reads the existing child's published fields under the `s.mu` it already
  holds. The refusal changes nothing: a revised message under the old name is
  never delivered to the existing child, so the model must read it, message
  it, or unarchive it deliberately.
- **Scope.** No request IDs, idempotency keys, or replay of a matching
  request. Top-level creation (`create_top_level_session`) is unchanged.
  `list_sessions` keeps its arguments and output; its description points to
  `list_children` for the caller's own children.

## Check your assumptions

None.

## Test plan

- **Same-name conflict** — `TestCreateSession`: change the `worker` row of the
  refusal table to expect
  `a child named "worker" already exists: session <worker ID>, idle` (the
  worker is idle there and nothing restarts it).
- **Inventory and lookup** — `TestCreateSession`, beside the `list_sessions`
  check after `worker` is created: `list_children` from A lists exactly
  `worker` with name `worker`, label `Worker`, state `idle`, no `archived` or
  `paused`; `{"name":"worker"}` returns the same single entry;
  `{"name":"missing"}` returns `[]`; `{"name":"Bad"}` is refused with the name
  error. After the remaining children are created, `list_children` lists them
  oldest first.
- **Archived match** — `TestArchiveTools`, after `archive_session` archives
  `kid`: `create_session` named `kid` from A is refused with
  `a child named "kid" already exists: session <kid ID>, parked, archived`;
  `list_children` returns `[]`; `{"include_archived":true}` returns `kid` with
  `archived: true`; `{"name":"kid"}` returns `kid` with `archived: true`. The
  grandchild never appears in A's listing.
- **Response lost after publication** — new test
  `TestInterruptedCreateSessionLeavesChildToFind` in `mcp_test.go`. It guards
  that a child whose `create_session` result never reached the parent is
  found by name, that a lookup sent during the creation waits for it, and that
  a retry with a changed message leaves the existing child untouched. No
  existing test holds a child's launch open while the same parent makes a
  second call: `TestStartHoldsUpNoOtherSession` gates the launch but only to
  race shutdown. Setup: one parked parent, a fake harness whose child's first
  `Send` is gated with `sendGateAgent`. From one attached connection send
  `create_session` named `fix`, wait for the gate, then close that connection
  without reading the result. From a second attachment of the same parent,
  send `list_children` with `{"name":"fix"}`, then release the gate. The
  lookup's response lists `fix` with the child's session ID. A further
  `create_session` named `fix` with a different message is refused naming
  that ID, and the child's history (via `session/get`) holds only the first
  message. The test passes whether the lookup reaches the parent's goroutine
  before or after publication; it fails when a lookup sent before publication
  can answer `[]`.
- `cmd/ox/web/src/toolInput.test.ts`: add `list_children` to the catalog and
  `["ListChildren", List]` to the icon table.
- Regenerate `internal/server/testdata/fixtures` with `go test ./internal/server
  -run TestFixtures -update`; `harness.jsonl` gains `list_children` in
  `ox_tools.names`.

## Implementation plan

1. `internal/server/create.go` `checkChildLocked`: find the existing child with
   `slices.IndexFunc` over `s.children(parent)` and return the refusal in the
   form above, built from `existing.id`, `existing.state`, `existing.archived`,
   `existing.paused`.
2. `internal/server/mcp.go`: add `listChildren` and its `tools` entry right
   after `list_sessions`. It decodes `{name, include_archived}` (refusing
   undecodable input with `invalid arguments`, and a nonempty `name` failing
   `childName` with the name error), posts to `caller`, and on the caller's
   goroutine locks `s.mu`, takes `s.children(caller)`, sorts by `createdAt`,
   filters, and builds the entries from `child.Name`, `labelLocked()`,
   `state`, `archived`, `paused`. A failed post responds `errSessionNotFound`.
   Description: "List your child sessions, oldest first, with each one's
   session ID, name, label, and state, and whether it is archived or paused.
   name returns only the child with that name, archived or not. Archived
   children are listed only with include_archived. It waits for a
   create_session of yours that is still starting a child."
3. `internal/server/mcp.go` `create_session` description: append "If a call
   is interrupted or ends without its result, the child may exist: look the
   name up with list_children before starting another." `list_sessions`
   description: append "For your own child sessions, use list_children."
4. `internal/server/mcp.go` `sessionInstructions`: after the `create_session`
   sentence, add a paragraph: "An interrupted `create_session` may still have
   started the child. Before starting another, look its name up with
   `list_children`. A child found that way took the message of the original
   call, not any revision of it: read it, message it, or archive it."
   In the archive paragraph, replace "leaves them out of `list_sessions`" with
   "leaves them out of `list_sessions`, and out of `list_children` unless
   asked".
5. `cmd/ox/web/src/toolInput.ts`: `ListChildren: List` in `icons`.
6. Tests and fixtures as in the test plan.

## Documentation updates

- `docs/dev/protocol.md` § Tools: document `list_children` (arguments,
  entries, ordering, archived rule, the wait behind an in-progress
  `create_session`, the `name` refusal) after `list_sessions`; add a sentence
  to `list_sessions` pointing to it; change the duplicate-name refusal in the
  `create_session` list to the new text; state under `create_session` that a
  caller that lost the result finds the child with `list_children` by name.
  Add `list_children` to the `ox_tools.names` example at line 129, after
  `list_sessions`.
- `docs/teamwork.md`: add to **Cleanup**: "When an agent's request to start
  a child is cut off, it looks the child up by name, archived or not, before
  starting another." The teamwork screenshots
  show no Ox tool list and need no change.
