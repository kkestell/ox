# Review: Child-only messaging and independent top-level sessions

## Scope and coverage

Reviewed the uncommitted change on `child-only-messaging`, based on `3f5a97c3d32d8760db4a648fe7931f84072b146c`, against `agents/plans/2026-12-04-child-only-messaging.md`. The tree had 29 modified tracked files and the untracked plan. Reviewed the changed production paths, their callers and tests, and the affected documentation and workflow instructions.

The parent ID remains fixed at child admission. `childOfLocked` uses that identity for send, archive, and unarchive; no other call path queues an ordinary message to an existing unrelated session. Normal turn reports derive the recipient from the same parent ID, including after restore. A first-message drop notice is separate and still uses the message's sender attribution, as intended. The title of an agent-started session remains independent of its starter. Ur's approval continuation belongs to the current turn's `asking` step; interrupt discards that step and cancels the approval, and the existing agent approval snapshot and answer path carry the new request. Pi uses its existing dialog lifetime. Claude's existing permission boundary has the exception in F1.

The edited requirements match the plan's specified replacements. The parent excluded the pending revisions of **Pi's tool approvals** and **Message delivery**. Open bug issues were checked; #381 already records the intermittent child-report test failure.

Gaps:

- The user waived UI tests. The app findings below are source traces; no UI test was run. No screenshot of the new approval card was supplied to the reviewer, although the plan calls for one.
- No new live or suite runs were authorized in this review. The parent supplied the successful final-tree checks listed below.

## Summary

| ID | Severity | Category | Action | Status | Title |
| -- | -------- | -------- | ------ | ------ | ----- |
| F1 | Medium | Harness behavior | Rejected | Rejected | Claude settings can override the new approval requirement |
| F2 | Medium | Requirements | Fix | Open | Top-level session approval shows only the title |
| F3 | Medium | Testing | Fix | Open | Mac transcript test expects a now-refused peer message |
| F4 | Medium | Correctness | Fix | Open | The standalone review skill cannot reach an unrelated author |
| F5 | Low | Documentation | Fix | Open | README and permission-mode description contradict the new behavior |

## F1. Claude settings can override the new approval requirement

Medium · Harness behavior · Rejected · `internal/claude/claude.go:70`, `internal/claude/approval.go:40`

Rejected: the user's own allow rules win, by the user's decision.

**Sessions can start top-level sessions** requires a user approval in both modes. A user whose ordinary Claude configuration already grants permission for Ox's tools can ask an Ox Claude session to delegate to a new top-level session. Ox's new routing does not ensure that a permission request will appear for that call. A session may be created with a worktree and start consuming work and tokens without the intended confirmation.

### Evidence

The documented Claude permission behavior (`docs/harnesses/claude-code.md:552-554`) is that in manual mode a call matching a settings allow rule does not emit a permission request. Ox runs Claude in that mode (`internal/claude/claude.go:62-70`), continues to load user and project settings, and only removes the new tool from its own extra allowed-tool list. The flag settings at `internal/claude/claude.go:126-133` do not require a request for that tool. The new branch of `controlRequest` is effective only if Claude emits `can_use_tool`. The server's `tools/call` dispatcher (`internal/server/mcp.go:67-99`) calls the tool with no independent approval state. Removal from Ox's allow list is not equivalent to requiring a permission request in the presence of the user's other rules.

`TestAutoApproval` feeds an already-emitted request (`internal/claude/approval_test.go:194-199`). The ordinary-config live test (`internal/server/live_test.go:1080-1093`) establishes the happy path, not that the request is compulsory with the settings Claude normally loads.

### Action

Enforce the required prompt at the Claude permission boundary, using its supported explicit approval policy, while retaining the user's rules for unrelated tools. Derive the policy from the same server-approved tool classification rather than introducing a second tool list that must stay in sync. Confirm the policy against real Claude behavior and record that behavior in `docs/harnesses/claude-code.md`. Extend the existing top-level-session live test to cover ordinary user/project preapproval settings: the creation must wait for an Ox approval, denial must not create a session, and approval must create one. Keep the existing prompt-routing test.

## F2. Top-level session approval shows only the title

Medium · Requirements · Fix · `apple/Sources/Ox/ApprovalsView.swift:141-155`, `apple/Sources/OxKit/Wire.swift:1064`

Ask any top-level session to start a new session in a different workspace, with a particular message or model. When the new permission card appears, it reads `Allow CreateTopLevelSession?` and shows the title. The workspace, worktree choice, message, harness, model, and effort are not shown. The user cannot tell what they are agreeing to start. This newly reaches **Allow and Deny**, which promises that Allow approves the tool's input exactly as shown.

### Evidence

All three harnesses now send the creation arguments as a permission request. `Approval.subject` (`apple/Sources/OxKit/ToolInput.swift:23-26`) uses `toolSummary`; the new tool already has `title` as its subject field (`apple/Sources/OxKit/Wire.swift:1062-1065`). `toolCommand` (`Wire.swift:1098-1101`) returns nil for non-shell tools. The permission card consequently renders only that subject (`ApprovalsView.swift:151-153`), not any other argument. `Store.allow` (`apple/Sources/OxKit/Store.swift:693-696`) accepts the entire input, including the unseen fields. The transcript's tool summary also contains only the title. This is a direct trace of what the new request renders, not an assertion about its visual appearance on a particular screen size.

### Action

Show the actual top-level creation request in its approval card, including the complete first message and the workspace and settings choices (including inherited/default choices where relevant), so the user can review the requested start before approving. Keep an OxKit test in `ToolInputTests` for both prefixed and unprefixed names and a request containing a multiline message and non-default choices. Check the card on the shared app view and take the planned screenshot. If the user continues to waive UI tests, record that explicitly.

## F3. Mac transcript test expects a now-refused peer message

Medium · Testing · Fix · `apple/macOS/Tests/TranscriptTests.swift:213-230`

The normal Mac transcript suite will fail its existing message test even with correct new messaging behavior. It creates two independent top-level sessions, sends from one to the other, and expects a sent-message row and a received message. This test no longer guards **Messages sent** or **Messages in the transcript**.

### Evidence

The fixture starts a real disposable `oxd` (`apple/macOS/test.py:123-136`) with two ordinary sessions; `Script.reply` translates the prompt to `send_message` (`test.py:241-243`). Neither session is the other's child. The new `sendMessage` check (`internal/server/mcp.go:324-331`, `childOfLocked` at 597-607) returns `not a child of yours` before queuing anything. The assertions at `TranscriptTests.swift:224-229` require the opposite. No UI run is needed to decide whether the fixture still describes a valid allowed message; the test's setup is invalid by the new rule.

### Action

Keep `testMessagesBetweenSessions`'s coverage of a successful sent and received message, but create the recipient as the sender's child. Select that child by its session identity and run the existing assertions. The server tests already guard peer refusal; a separate app refusal test is not necessary for this finding. The user waived UI test execution, not keeping the checked-in test consistent with the behavior.

## F4. The standalone review skill cannot reach an unrelated author

Medium · Correctness · Fix · `skills/review/SKILL.md:21-25`, `skills/review/SKILL.md:62-68`

A user can ask a new session running the repository's standalone review skill to review a change written by another session. When the review finds defects, the skill selects that other session as the author based on `list_sessions` and instructs the reviewer parent to message it to make repairs. That author is normally not its child. The repair round cannot start as instructed, so a formerly supported review workflow stalls.

### Evidence

The author discovery at `skills/review/SKILL.md:21-25` places no ancestry condition on author identity. The repair instructions at 62-68 have only self, another session, and no author branches. In the second branch they call `send_message` and end the turn waiting for work. `internal/server/mcp.go:597-607` now permits only a direct child. The changed `.claude/skills/ox-dev-*` instructions address their own children but leave this separate skill's dependency on peer messaging in place. A related outdated instruction is in `skills/handoff/SKILL.md:33-35`: the successor cannot message children of its predecessor, and at 60-61 it describes the obsolete top-level-start eligibility rule.

### Action

Bring the checked-in standalone skills' instructions into line with the new relationship rule. The review skill should send repairs to an existing author only when that author is its child; otherwise use its existing fixer-child path with the review artifact. For handoff, use `read_session` for the predecessor's children and update the description of when starting a top-level successor is refused and when its reports arrive. Check the branches of those instructions against the tool contract. These are instructions, not executable code; no mock test is needed.

## F5. README and permission-mode description contradict the new behavior

Low · Documentation · Fix · `README.md:19-23`, `docs/functional-requirements.md:215-221`

The feature overview still advertises two-way messaging between sessions and says all sessions started by an agent report back. It also limits starting top-level sessions to the ones the user created. A user reading the intended behavior for coordinating work would expect actions the new version refuses. Separately, the Auto description in **Permission modes** lists only questions and risky shell commands as exceptions to automatic approval, contradicting the new specifically-required approval.

### Evidence

`README.md:19-23` describes the former behavior; the revised requirements at `docs/functional-requirements.md:251-281` and `internal/server/report.go:15-20`, `internal/server/mcp.go:597-607` establish the new child-only behavior. The new **Sessions can start top-level sessions** and **Working together without approval** explicitly require approval in Auto, but **Permission modes** at 215-221 has not acquired that exception. The protocol's matching description (`docs/protocol.md:706-711`) has already been updated.

### Action

Correct the README feature bullets. Ask the user to approve the minimal corresponding amendment of **Permission modes**, since only the user owns that requirement's text. The plan's approval rule already settles the behavior; no new design or test is needed. The other two pending requirement edits are excluded from this review.

## Checks run

- Read-only source and diff inspection; `gh issue list --label bug` succeeded.
- Parent reports `make test` (foreground), `make live` (`TestLive`, `TestLiveUr`, `TestLivePi`), and `make mac-test` passed on the reviewed tree.
- UI tests not run by the user's decision. No approval card screenshot supplied for review. No additional test was run.

## Verdict

Fixes needed — F1–F5 are open. The underlying parent-child routing and removal of persisted starter identity are coherent; the outstanding work is at the approval boundary, the permission card, and the tests and instructions that consume the changed tool contract.
