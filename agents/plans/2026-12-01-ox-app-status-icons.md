# Status icons in Ox.app's sidebar and tool rows

## Goal

Ox.app's sidebar and transcript tool rows use one design language for status:
shape says how far along something is, color says whether it needs the user.
A tool call waiting on the user's approval shows as waiting, not running.

Shapes: `circle` nothing running or finished; `circle.fill` settled;
`circle.circle.fill` working now; `circle.circle` working in the background.
Colors: secondary nothing needs you; accent working now; orange waiting on
you; red failed.

## Related code

- `macos/Sources/Ox/SidebarView.swift` (`SessionRow`) — the session's icon by
  `session.archived` and `session.state`; a spinner for running.
- `macos/Sources/Ox/TranscriptView.swift` (`ToolView`, `RowView`, `WorkView`,
  `Latest`, `TranscriptView`, `DetailView`) — the tool row's icon by
  `tool.outcome`; tool rows render in `RowView` and in `Latest`.
- `macos/Sources/OxKit/Wire.swift` (`Approval`) — decodes `request_id`,
  `tool_name`, and `input`; drops the request's `tool_use_id`.
- `macos/Sources/OxKit/Store.swift` (`waiting(_:)`) — the live transcript's
  approvals minus those with an answer in flight; the approval cards read it.
- `macos/Sources/OxKit/Transcript.swift` (`Tool`) — `id` is the `tool_use_id`;
  `outcome` is running, done, failed, or stopped.

## Decisions

- **Matching an approval to its tool row.** Both harnesses put `tool_use_id`
  in the approval's `request`: Claude's `can_use_tool` (`docs/protocol.md`
  "Approval lifecycle", `docs/harnesses/claude-code.md` "can_use_tool") and
  Ur's shell request (`internal/ur/engine/turn.go`). Ox forwards only
  `can_use_tool` requests (`internal/claude/approval.go`). `Approval` gains
  `toolUseID: String?`, decoded from `request.tool_use_id`. It stays optional:
  a subagent's call carries the subagent tool's ID, which no top-level row has,
  so such an approval matches no row, and the `Agent` row shows running.
- **Construction.** Waiting is derived, never stored: the tool's outcome
  stays the transcript's, and `Store.waiting(_:)` stays the one source of
  approvals still waiting on the user. A tool is waiting when its outcome is
  `.running` and a waiting approval names its ID. Deriving from
  `Store.waiting` rather than `Transcript.approvals` makes the row leave
  waiting the moment the user answers, together with the card, and return to
  waiting if `oxd` refuses the answer. Order does not matter: Claude's
  `tool_use` precedes its `control_request` ("can_use_tool", order on stdout),
  and Ur publishes `tool_use` before `approval`, but a derived status would be
  right either way. During a reload (`.loading` with a previous transcript)
  `waiting` is empty and the row shows running until the snapshot installs.
- **The rule's home.** OxKit gets `Tool.Status` (`running`, `waiting`, `done`,
  `failed`, `stopped`) and `Tool.status(awaiting: Set<String>) -> Status`,
  and `Store.awaiting(_ id: String) -> Set<String>`, the `toolUseID` of each
  approval in `waiting(id)`. The views map `Tool.Status` and `Session.state`
  to symbols and colors; those mappings are rendering and stay in the views.
- **Passing it to rows.** `DetailView` computes `store.awaiting(session.id)` and
  passes it to `TranscriptView`, which passes it through `WorkView` and
  `Latest` to `RowView` and `ToolView`. `RowView.==` compares it, so a row
  re-renders when an approval arrives or ends. The set holds at most a few IDs.
- **Requirements.** "Tool calls" gains waiting on the user's approval (see
  Requirement changes). "Session status" and "Permission requests" hold
  unchanged: the same states show, with new symbols.

## Check your assumptions

1. **Tool calls show when they wait on your approval.**
   - **Plan:** A tool call the agent is waiting for you to approve shows as
     waiting (orange) instead of running, and the "Tool calls" requirement
     says so. The web client does not show this; it becomes a requirement only
     Ox.app meets until the web UI is retired.
   - **Alternative:** Keep the requirement as is and treat waiting as Ox.app
     styling. Nothing then guards it from regressing.

## Test plan

- `StoreTests` (Approvals): new `toolWaitsWhileItsApprovalWaitsOnTheUser`.
  Open `pinned` with a `tool_use` (`toolu_1`) in history and an approval whose
  `request` carries `tool_use_id: toolu_1`. Expect `awaiting == ["toolu_1"]`
  and the tool's `status(awaiting:)` `.waiting`. Answer it: `awaiting` is
  empty and the status `.running`. Refuse the answer: `.waiting` again. Write
  `approval_answered` then `tool_result`: `.done`. Add an optional
  `toolUseID` parameter to `approvalFields` and `asked`.
- `TranscriptTests`: one test of `Tool.status(awaiting:)` over every outcome:
  only `.running` with its ID in the set is `.waiting`; done, failed, and
  stopped keep their outcome when the set holds their ID.
- `WireTests`: an approval decodes `tool_use_id` when present, and `nil`
  when absent.
- By hand: `macos/build.sh`, run against `make dev` with a Haiku session in
  Manual; ask it to `touch` a file and watch the sidebar row and tool row
  through waiting, running, done; check idle, parked, archived, and pinned
  rows.

## Implementation plan

1. `macos/Sources/OxKit/Wire.swift`: add `toolUseID: String?` to `Approval`,
   decoded from `request.tool_use_id`, and an `init` parameter defaulting to
   `nil`.
2. `macos/Sources/OxKit/Transcript.swift`: add `Tool.Status` and
   `Tool.status(awaiting:)`.
3. `macos/Sources/OxKit/Store.swift`: add `awaiting(_:)` beside `waiting(_:)`.
4. `macos/Sources/Ox/TranscriptView.swift`: thread `awaiting` from
   `DetailView` to `ToolView` and include it in `RowView.==`. `ToolView`
   switches on `tool.status(awaiting:)`:
   - running: `circle.circle.fill`, `Color.accentColor`,
     `.symbolEffect(.pulse)`
   - waiting: `circle.fill`, orange
   - done: `circle.fill`, secondary
   - failed: `circle.fill`, red
   - stopped: `circle`, secondary
5. `macos/Sources/Ox/SidebarView.swift`: `SessionRow`'s icon:
   - archived: `circle`, tertiary
   - running: `circle.circle.fill`, `Color.accentColor`,
     `.symbolEffect(.pulse)`
   - requires_action: `circle.fill`, orange
   - background: `circle.circle`, secondary
   - idle: `circle.fill`, secondary
   - parked: `circle`, secondary

   Each icon sets its own `foregroundStyle`, so the label's secondary style
   for archived sessions does not recolor it. The pin stays `pin.fill` at the
   trailing edge.
6. Tests as in the Test plan, in `macos/Tests/OxKitTests/StoreTests.swift`,
   `TranscriptTests.swift`, and `WireTests.swift`.
7. `docs/functional-requirements.md`: the "Tool calls" change below.

## Requirement changes

- **Changed:** Tool calls.
  - Old: "**Tool calls.** Each tool call shows its name, a summary of its
    input, and whether it is running, done, failed, or stopped, with any
    images its result returns, such as a picture the agent read, shown beneath
    it; expanding it shows the full input and the result's text."
  - New: "**Tool calls.** Each tool call shows its name, a summary of its
    input, and whether it is running, waiting on the user's approval, done,
    failed, or stopped, with any images its result returns, such as a picture
    the agent read, shown beneath it; expanding it shows the full input and
    the result's text."
