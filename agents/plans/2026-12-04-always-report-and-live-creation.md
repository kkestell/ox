# Report every turn, and create live sessions through one helper

## Goal

Two fixes from the
[second December 4 structural audit](../audits/2026-12-04-structural-audit-2.md).

- **F1 ([#382](https://github.com/kkestell/ox/issues/382)).** A session that
  reports to another one stops sending a turn report when its last step was a
  `send_message` to its recipient. The server matches the two through Claude's
  `_meta["claudecode/toolUseId"]`, which Ur copies and Pi does not send. As a
  result, a Pi session sends a report even after such a message. The user chose
  to drop the suppression for every harness: each turn's result and each exit
  becomes a report, whatever the session sent in that turn. All of the machinery
  that joined MCP acceptance to tool-use steps goes away. Ox already tells
  every child "Use send_message only to ask <parent> something before you
  finish", and that instruction stays.
- **F2 ([#376](https://github.com/kkestell/ox/issues/376)).** All five live
  `session/create` sites for an ordinary session go through one helper that
  owns the request's shape, including the required first prompt. This fixes
  `TestLivePi`, which oxd currently refuses with `text or images are
  required`.

## Related code

- `internal/server/report.go` — `reporting` (`reports`, `step`, `answered`,
  `told`), `report`, `told`, `readyLocked`, and `takeReports`.
- `internal/server/session.go:70-72,99-101,516-518` — the `reporting` field.
  It is built only for a session that reports to another, and `onUpdate`
  calls `report`.
- `internal/server/mcp.go:66-96,113-120,311-355` — `handleMCP` decodes `_meta`.
  `tool.call` takes a `toolUseID`. `sendMessage` posts `told` to the caller
  before it answers.
- `internal/server/mcp.go` — every other tool function's
  `toolUseID string` / `_ string` parameter.
- `internal/ur/engine/mcp.go:163-169` and `turn.go:347` — `forwarder.call`
  sends Claude's `_meta` key with Ur's tool-call ID.
- `internal/server/client_test.go:229-260` — `tool` and `toolUse`.
  `toolUse` sends the `_meta` ID.
- `internal/server/mcp_test.go:1458-1600` — `TestChildReports`, including
  the "told its parent" and "late" cases.
- `internal/server/live_test.go` — `live.create` (`:82-95`), the
  local-command section (`:540-562`), the worktree section (`:1051-1063`),
  the "child reports" section (`:1125-1222`), `TestLiveUr` (`:1354-1362`,
  `:1405-1408`), and `TestLivePi` (`:1575-1582`, `:1618-1622`).

## Decisions

- **Requirements:** **Session reports** changes as approved: a report is
  sent at the end of every turn, including when the session's last action was
  a message to the session that started it. Because nothing can suppress a
  report any more, the property #71 protected (a message's acceptance never
  suppresses another turn's report) holds by construction for Claude, Ur, and
  Pi. **Messages between sessions** is unchanged: `send_message` still answers
  once the recipient accepts, and only that answer goes away from the post to
  the caller.
- **Construction:** The `told`/`step` join has no state left, so
  `reporting` loses `step`, `answered`, and `told`. That leaves one field.
  The `reporting` type goes, and `session` gets
  `reports []agent.Report`, guarded by `Server.mu`.
  `onUpdate` calls `sess.report(update)` for every session. `report` already
  drops a report whose `reportsToLocked` is nil, so the nil-pointer gate
  is no longer needed. `report` handles only `UpdateResult` and
  `UpdateExited`.
- **Ownership:** This removes state. The session goroutine no longer owns step
  or accepted-call IDs. `sendMessage` no longer posts to its caller, so a
  `send_message` waits only on the recipient's goroutine.
- **MCP boundary:** `tools/call` decodes only `name` and `arguments`.
  `tool.call` drops `toolUseID`. Ox's MCP server reads nothing from
  `_meta`, and Ur sends none. `docs/harnesses/claude-code.md` keeps its
  observation that Claude sends `_meta`, since that remains true of Claude.
- **Live creation (F2):** `createLive(c *client, workspace, harness string,
  settings agent.Settings, worktree bool) string` sends `session/create`
  with `workspace_id`, `harness`, `model`, `effort`, `permission_mode`,
  `text: firstPrompt`, and `worktree` only when it is set. It decodes
  `session_id`, fails the test when the ID is empty, and returns at once. It
  does not wait for the first turn. Each caller owns what it observes
  afterward: the creation announcement, the title, the first result, or idle.
  Every ordinary creation starts with `firstPrompt` ("Reply with just the word
  ok."), which the Ur and Pi sites already use or can use. Protocol tests
  that send invalid or unusual creation requests keep building them directly.
- **Title reads in Ur and Pi live tests:** Once a session is created with its
  prompt, its prompt label arrives in `session/created` and the generated
  title arrives as the only `session/labeled`. Each `turn` helper calls
  `c.forget(id)`, which drops a title that arrived earlier. Each test
  therefore reads the title with `labelIn` right after `createLive` and
  before its first `turn`. Pi's two `labelIn` calls become one.

## Check your assumptions

1. **A child's message to its parent no longer replaces its report.** Kept
   (user approved).
   - **Plan:** When a child or a started session messages the session that
     started it as its last action, that session also receives the turn's
     report afterward, on every harness.
   - **Alternative:** Keep suppression by recognizing a successful
     `send_message` in each harness's own tool updates. It costs a small
     name-and-recipient match in the server and a live suppression check for Ur
     and Pi.

## Test plan

- A child that messages its parent during its turn still reports that turn
  (server, `TestChildReports`). In the "waiting on approval" case, the child
  sends its message with `client.tool` while its turn waits on approval. After
  the approval, the parent takes both the message and the child's report of
  that turn (`You said: approve Bash {}`). The case's log line and the test's
  comment describe this behavior.
- Delete the "a message whose tool_use belongs to an ended turn" case from
  `TestChildReports`, because the binding it tested no longer exists. Update
  the count of reports in the parent's history to match.
- Delete `client.toolUse`; `client.tool` builds its own `tools/call`.
- Live "child reports": keep the `done` case, which shows a child's final
  reply reaching its parent. Delete the `quiet` and `later` cases, the `told`
  helper, and `noAnswer`, and update the section comment. No live case grades
  whether the model messages its parent.
- `TestLive`, `TestLiveUr`, and `TestLivePi` all create through `createLive`.
  `make live` passing shows the Pi fixture reaches its harness assertions.
- `go build ./...`, `make test`, and `make live` run after the last edit. No
  UI or app checks: Ox.app and the protocol shapes the app reads are
  unchanged.

## Implementation plan

1. `internal/server/report.go`: delete `told` and the step fields. Replace
   `reporting` with `session.reports`, and update `report`, `readyLocked`,
   `takeReports`, and their comments. `report`'s comment no longer mentions
   steps or `send_message`.
2. `internal/server/session.go`: replace the `reporting` field and its
   construction with `reports []agent.Report` (guarded by `Server.mu`).
   `onUpdate` calls `report` unconditionally.
3. `internal/server/mcp.go`: drop `_meta` from the `tools/call` decode and
   `toolUseID` from `tool.call` and every tool function. `sendMessage`
   answers `Message queued for <id>.` right after acceptance.
4. `internal/ur/engine/mcp.go` and `turn.go`: `forwarder.call(name,
   arguments)` sends only `name` and `arguments`. Update its comment.
5. `internal/server/client_test.go` and `mcp_test.go`: make the test changes
   above.
6. `internal/server/live_test.go`: add `createLive`. Route `live.create`, the
   local-command section, the worktree section, `TestLiveUr`, and
   `TestLivePi` through it. In `TestLivePi`, read the title right after
   creation, then wait for the first turn's `idle` before the first `turn`. In
   `TestLiveUr`, move the title read before the first `turn`. Trim the "child
   reports" section as above.
7. Make the documentation edits below, then run `make docs`.

## Requirement changes

- **Changed: Session reports.**
  - Old: "… A report carries only the start of a long reply, none is sent when
    the sender's last action was a message to the session that started it, and
    reports not yet delivered are dropped when `oxd` stops or that session is
    deleted."
  - New: "… A report carries only the start of a long reply, and reports not
    yet delivered are dropped when `oxd` stops or that session is deleted."

## Documentation updates

- `docs/protocol.md`, Session reports: delete the sentences from "It makes
  none for a turn whose last step…" through "…a call without one marks no
  step."
- `docs/architecture.md`: in the state table, drop "a reporting session's step
  and accepted `send_message` IDs" from the session goroutine's row. In **Turn
  reports**, delete the sentence about the goroutine owning step and accepted
  call IDs and the mark preceding the `tool_result`.
