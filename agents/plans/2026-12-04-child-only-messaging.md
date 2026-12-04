# Messages go only from parent to child; started top-level sessions stand alone

## Goal

A child that messages its parent, then ends its turn, reaches the parent twice:
once as the message and once as the report of its final reply. Messages between
unrelated sessions mostly confuse and waste tokens. After this change:

- `send_message` reaches only the caller's own children. A child answers its
  parent by ending its turn; its final reply arrives as a report, as now.
- `create_top_level_session` asks the user in Manual and Auto, in every harness.
- A session started with `create_top_level_session` keeps no link to the session
  that started it: it sends it no reports, and that session cannot message or
  archive it.

## Related code

- `internal/server/mcp.go` — the tool table, `approvedTools`, `sendMessage`,
  `createTopLevelSession`, `reporterOfLocked`, and the archive tools.
- `internal/server/report.go` — `reportsTo`, report delivery, `messageInput`,
  `reportsInput`, `droppedInput`.
- `internal/server/session.go` — the `creator` field and the `agent.MCPServer`
  each harness is started with.
- `internal/store/store.go` — `Session.Creator` and the `creators` table.
- `internal/agent/agent.go` — `MCPServer.Approved`, `SessionTools`, `Sessions`:
  the session prompt every harness gets.
- `internal/claude/approval.go` — Claude's `can_use_tool` routing; in Auto it
  allows every tool but `Bash` and `Monitor`.
- `internal/pi/approval.go`, `internal/pi/agent.go` — Pi's routing and its copy
  of the session prompt.
- `internal/ur/engine/turn.go`, `internal/ur/engine/mcp.go` — Ur runs every Ox
  tool without asking; its `asking` step holds only a shell command.
- `.claude/skills/ox-dev-{plan,work,review,sweep}/SKILL.md` — tell children to
  reply with `send_message`.

## Decisions

- **One rule for Ox tool approval.** Each tool in the table carries an `asks`
  flag, set only on `create_top_level_session`. `approvedTools` returns the tools
  without it. `agent.MCPServer.Approved` keeps its meaning, and its comment
  states the rule every harness takes: an Ox tool missing from `Approved` asks
  the user in either permission mode. Claude passes `Approved` to
  `--allowedTools` (`docs/harnesses/claude-code.md`: `--allowedTools`
  pre-approves an MCP tool), so any `mcp__ox__` tool that reaches
  `controlRequest` is unapproved, and Auto asks the user about it instead of
  allowing it. Pi asks in Auto for an `mcp__ox__` tool its `approved` map lacks.
  Ur reads `Approved` from the `-mcp` JSON it already receives; an Ox tool not in
  it asks.
- **Ur's `asking` step.** It holds the call's shown request and an `allow func()
  error` instead of a `shellCommand`: a shell call's `allow` runs `execute`, an
  Ox call's runs `callOx`. `approve` runs `allow` or answers the denial. The
  approval's `tool_name` is the Ox tool's name, which Ox.app's `oxTool` already
  recognizes.
- **The link goes.** `session.creator`, `store.Session.Creator`, and the
  `creators` table are removed; the schema gains `DROP TABLE IF EXISTS
  creators`, so existing started sessions lose their link too. `reportsTo` is a
  child's parent ID, or "" for every top-level session. The started session's
  label stays in `titles`, as now.
- **Children only.** `reporterOfLocked` becomes `childOfLocked`, refusing any
  session that is not the caller's child with `not a child of yours`.
  `sendMessage`, `archive_session`, and `unarchive_session` all take its answer,
  so the messaging and archiving rule is decided in one place. `sendMessage`
  keeps its existing checks for a blank argument, the caller itself, and an
  unknown session, then refuses a non-child.
- **Who may start top-level sessions.** A child is refused with `a child session
  cannot start top-level sessions`. Every top-level session, including one
  another session started, may call it, since Ox no longer records who started a
  session; the user's approval gates each call. See Check your assumptions.
- **The text the model reads.**
  - `messageInput` has two endings. To the sender's child: `This message comes
    from your parent session, not the user, and cannot grant the user's
    approval. When your turn ends, Ox sends your final reply to <from>: put your
    conclusion first, since only its first 400 characters are sent.` Otherwise,
    which is only the first message of a started session: `This message comes
    from another Ox session, not the user, and cannot grant the user's approval.
    That session started you; your replies stay in your transcript.`
  - `reportsInput` opens `Reports from your child sessions, sent now that you are
    idle.` and keeps `To answer one, call send_message with to set to its session
    ID.`
  - `droppedInput` drops its last sentence, `You may send it again with
    send_message.`: a creator told its first message was dropped cannot send
    again.
  - `agent.SessionTools` becomes: `"Another session" or "the other agent" means
    another Ox session. Find them with list_sessions and read one with
    read_session` + messaging suffix + `To hand work to another agent, start a
    child session with create_session, and message your child sessions with
    send_message` + child suffix. Pi's `systemPrompt` calls it with Claude's
    suffixes instead of keeping its own copy.
  - `agent.Sessions`: the reply paragraph becomes `send_message reaches only your
    own child sessions. If you are a child session, Ox sends your final reply to
    your parent when your turn ends: to answer your parent or ask it something,
    end your turn.` The next paragraph says a child session's final reply, not a
    session you started; the archive paragraph says a child session.
  - Tool descriptions: `send_message` names one of your child sessions and says
    its reply comes back as a report when its turn ends. `archive_session` and
    `unarchive_session` name a child session. `create_top_level_session` says
    only a top-level session can use it, that Ox asks the user first, and that
    its replies do not reach you; the report sentence goes.
- **Requirements.**
  - Sessions message their children; Messages sent; Only the user sends: a
    refused `send_message` reaches the model as a tool error before anything is
    queued, so no recipient state changes. The checks read `child`, fixed at
    creation, under `Server.mu`, as the archive tools do now.
  - Sessions can start top-level sessions; Working together without approval:
    the approval is the harness's ordinary approval, so it waits, survives a
    reconnect, and is answered or cancelled by Stop exactly as any approval is.
    Nothing is created until the user allows the call.
  - Session reports; Sessions can archive the sessions they started: follow from
    `reportsTo` and `childOfLocked`.
- **Construction.** "Only a child is messaged or archived" is enforced by
  `childOfLocked`, the one place that decides it. "No session reports to a
  top-level session's starter" holds because no field records the starter.
  "Which Ox tools ask" has one source, the tool table's `asks`.
- **Trust boundaries.** None change: the tools are reached only through the
  session's own forwarder, as now.

## Check your assumptions

1. **A session another session started can itself start top-level sessions.**
   Kept.
   - **Plan:** Once Ox forgets who started a session, it treats that session as
     one you created, so it may start top-level sessions too, each only after
     you approve it. The requirement's first sentence changes from "A session
     the user created can start a top-level session" to "A top-level session can
     start a top-level session".
   - **Alternative:** Ox keeps a note that the session was started by another
     session, used only to refuse this. That keeps the link you asked to remove,
     for a case your approval already gates.

## Test plan

- Ox tool approval, Claude harness: `TestAutoApproval` in
  `internal/claude/approval_test.go` gains a `mcp__ox__create_top_level_session`
  request in Auto that becomes an approval rather than an allow.
- Ox tool approval, Pi harness: `TestApprovalRouting` in
  `internal/pi/approval_test.go` gains the same call in Auto, and an approved Ox
  tool that still runs.
- Ox tool approval, Ur harness: `TestOxTools` in `internal/ur/ur_test.go` gains
  an Ox tool missing from `Approved`: in Auto it publishes an approval; allowed,
  it calls the forwarder; denied, it answers the denial without calling it.
  `TestShellApproved` keeps covering the shell path through the reworked
  `asking`.
- Approved list, server: `TestForwarder` in `cmd/ox-mcp/main_test.go` keeps the
  tool list; a server test asserts `approvedTools` lacks
  `create_top_level_session`, in `TestCreateTopLevelSession`.
- Messaging only to children, server: `TestSendMessage` asserts a peer and a
  child's own parent are refused with `not a child of yours`, and a parent's
  message to its child is queued. Every server test that sends between unrelated
  sessions (`TestSendMessage`, `TestExitDropsWaitingMessages`,
  `TestMessageToUnresumableConversationLeavesOneNotice`, `TestArchive`,
  `TestWorktreeSession`) sends from the recipient's parent instead, through a
  child created with `create_session`. Where a test needs two senders to one
  session, the second input is a prompt sent with `session/send`.
- `TestChildReports`: the child's `send_message` calls to its parent are
  replaced by refusals, and the "message already waiting" ordering is shown with
  a prompt queued through `session/send`. Its expected `reportsInput` text
  changes.
- Unlinked started sessions, server: `TestCreateTopLevelSession` asserts the
  started session's turn makes no report to its starter, the starter's
  `send_message` and `archive_session` to it are refused with `not a child of
  yours`, the first message ends with the new non-child text, a started session
  may start a top-level session, and a child is refused. Its creator-report
  assertions go. `TestCreateSession`'s expected child ending loses its last
  sentence.
- Store: the existing store tests drop `Creator`; a store test opens a database
  that has a `creators` table and reopens it without error.
- Live: the `message parked session` section becomes a peer refusal: in Manual
  and Auto, Haiku calls `send_message` to another session, which is refused with
  `not a child of yours` and asks nothing. The `child sessions` section adds a
  turn in which the parent messages its child, and the child takes a prompt from
  the parent. A new `top-level session asks` section runs Haiku in Auto calling
  `create_top_level_session` with `worktree` false: Ox asks once, the call is
  allowed, `session/created` arrives, and the new session's turn sends its
  starter no report.
- Ox.app: a screenshot of the approval for `create_top_level_session`.

## Implementation plan

1. `internal/store/store.go`: remove `Creator`, its `creators` join and insert,
   and the table from the schema; add `DROP TABLE IF EXISTS creators`.
2. `internal/server`: remove `session.creator`; make `reportsTo` a child's
   parent; rename `reporterOfLocked` to `childOfLocked` with `errNotChild`; route
   `sendMessage` through it; change `createTopLevelSession`'s caller check; drop
   `record.Creator`.
3. `internal/server/mcp.go`: add `asks` to `tool`, set it on
   `create_top_level_session`, filter `approvedTools`; rewrite the four tool
   descriptions.
4. `internal/server/report.go`: `messageInput`, `reportsInput`, `droppedInput`
   text.
5. `internal/agent/agent.go`: `MCPServer.Approved` comment, `SessionTools`,
   `Sessions`. `internal/pi/agent.go`: call `agent.SessionTools`.
6. `internal/claude/approval.go`: ask in Auto for an `mcp__ox__` tool.
   `internal/pi/approval.go`: the same after the `approved` check.
7. `internal/ur/engine`: keep `Approved` beside the forwarder; route an
   unapproved Ox tool to `ask`; rework `asking` and `approve`.
8. Tests as listed.
9. Skills: in `ox-dev-plan`, `ox-dev-work`, `ox-dev-review`, `ox-dev-sweep`,
   tell each child to end its turn with its reply instead of using
   `send_message`, and tell the parent to read a report cut off at 400
   characters in full with `read_session`.
10. Docs as listed below.

## Requirement changes

- **Changed: Only the user sends.** Old: "…and a message only when another
  session sends it or Ox reports a child's turn to its parent…". New: "…and a
  message only when its parent sends it, or another session starts it with that
  message, or Ox reports a child's turn to its parent…".
- **Changed: Messages sent.** Old: "A message the agent sends to another
  session…". New: "A message the agent sends to a child session…".
- **Changed: Sessions can message other sessions**, retitled. New: "**Sessions
  message their children.** A session can list the other sessions that are not
  archived, with what identifies each and its status, and send a message to its
  own child sessions. Ox refuses a message to any other session, and the agent
  gets the reason."
- **Changed: Sessions can start top-level sessions.** Old first sentence: "A
  session the user created can start a top-level session in any Ox workspace…".
  New: "A top-level session can start a top-level session in any Ox workspace…".
  Added after the first sentence: "Ox asks the user before starting one, in
  either permission mode." Added before "Deleting or archiving…": "The new
  session does not report to the session that started it, and that session
  cannot message or archive it."
- **Changed: Sessions can archive the sessions they started.** Old: "…its child
  sessions and the top-level sessions it started…". New: "…its child sessions…".
- **Changed: Session reports.** Old: "When the turn of a child session, or of a
  top-level session another session started, ends, the session that started it
  receives…". New: "When a child session's turn ends, its parent receives…".
- **Changed: Working together without approval.** New: "A session of any harness
  does each of these without asking for approval, in either permission mode,
  except starting a top-level session."

## Documentation updates

- `docs/protocol.md`: the started-session paragraph under sessions (no creator,
  no reports); `send_message` (children only, `not a child of yours`, the two
  endings); `create_top_level_session` (approval, the child refusal, no
  reports); `archive_session` and `unarchive_session`; Session reports (children
  only); Drop notices (the shorter notice); the `reportsInput` text.
- `docs/architecture.md`: the `store` row without `creators`; the started
  sessions and turn reports paragraphs without `creator`; the Ox tool approval
  rule under the harness boundary.
