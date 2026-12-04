# Structural audit of the Pi integration and first-prompt creation

## Scope and evidence

The whole repository at `abf08ea` on a clean worktree, also the tip of
`origin/main` at the start of the audit. Since the
[earlier December 4 structural audit](2026-12-04-structural-audit.md)
(`b515ce1..abf08ea`): 11 commits, including #373 (creation with its first
prompt), #372 (Pi), #370 (transcript scrolling), #377 (slop cleanup), #378
(prompt IDs), #379 (file reads during checkout), and #380 (sidebar sections).
This is the second structural audit on the same date.

Read the changes' plans and reviews, the earlier structural audits and their
findings, the commit messages and relevant diffs, the architectural and
protocol rules for the changed code, and the open and closed `bug` issues.
The earlier December 4 audit's F1 (#364, refused Delete stops a turn) is
still open. Its F2 (#365, client-chosen prompt IDs) landed in #378. The
November 30 audit's F1 (#289, two-request creation) landed in #373, also
closing #260. Neither closed finding is raised again. #379 resolves its
file-request ordering by using the owning goroutine rather than introducing
another readiness state.

Gaps:

- No live model or UI run in this audit. F1 is confirmed by tracing the
  installed Pi 1.5.2 MCP implementation through the Ox server. F2 is
  confirmed by the reported live failure and the source, not by another run.
- The status-bar tap and intermittent repository-read failure were not
  reproduced here. Their existing issues remain open. This audit does not
  attempt to resolve the other open issues outside the changed code.

## Summary

| ID | Cost   | Action   | Title                                                    | Places |
| -- | ------ | -------- | -------------------------------------------------------- | ------ |
| F1 | High   | Plan     | Final-step report suppression depends on Claude's MCP metadata | 10 |
| F2 | Medium | Plan     | Live harness tests restate the session creation request   | 5      |
| F3 | Medium | Rejected | Follow duplicates the scroll view's position              | 2      |
| F4 | Low    | Rejected | Pi's configured catalog and discovered catalog differ    | 4      |
| F5 | Low    | Rejected | Repository checks read worktree registrations unlocked   | 4      |

## F1. Final-step report suppression depends on Claude's MCP metadata

High · Plan

Tracked in [#382](https://github.com/kkestell/ox/issues/382).

Under **Session reports**, a session's last step that successfully messages
its parent or creator suppresses the automatic turn report. Ox recognizes
this step through two streams of facts: the recipient's acceptance of the
message in the MCP request and the tool-use ID and turn lifetime in the
sender's harness updates. The session goroutine owns the latter. Today the
server joins the streams using `_meta["claudecode/toolUseId"]`. Claude
supplies it and Ur deliberately emulates it. Pi's native MCP client does
not. The code treats the missing ID as a call that marks no step, even
though the message was accepted by the right recipient.

A Pi child that calls `send_message` to its parent as its last action and
then finishes with a nonempty reply delivers both the message and the turn
report. The parent can start an extra turn for the report; in an orchestration
workflow it can also misinterpret the second delivery as completion of new
work. The same holds for agent-started top-level sessions. Pi is now a real
harness, so missing Claude metadata is not an unusual third-party client.

### Places

- `internal/server/mcp.go:66-96` — `handleMCP` decodes the Claude-specific
  metadata and passes its string ID to every tool handler.
- `internal/server/mcp.go:311-355` — `sendMessage` waits for acceptance but
  skips the mark when the ID is empty; otherwise it waits for `caller.told`.
- `internal/server/report.go:15-98` — the sender owns step IDs, the answered
  flag, and accepted-call IDs; only their intersection suppresses a report.
- `internal/ur/engine/mcp.go:166-168` — Ur supplies Claude's metadata key with
  its own tool-call ID.
- `internal/pi/ox.js:5-15` — Pi registers Ox's MCP server with Pi's native
  client. The separate permission hook has `event.toolCallId`, but supplies it
  only in the approval dialog, not the corresponding MCP request.
- `internal/pi/agent.go:230-239,421-436` — Pi's updates carry tool-call IDs
  and its final result reaches the same report state machine as Claude's.
- `cmd/ox-mcp/main.go:55-58` — forwards the MCP bytes without enriching them.
- Installed Pi 1.5.2, `pi-coding-agent/dist/extensions/mcp/tools.js`,
  `createMcpToolDefinition` — direct MCP tool `execute(_toolCallId, …)`
  does not use `_toolCallId` when calling the MCP client.
- Installed Pi 1.5.2, `pi-mcp/dist/client.js:234-255` — `callTool` sends
  `name` and `arguments`; `requestInternal` adds only a progress token.
- `docs/protocol.md`, Session reports — explicitly says a call without
  `claudecode/toolUseId` marks no step.

### Defects

- [November 24 audit F1](2026-11-24-audit-2026-11-24.md#f1-a-late-child-message-suppresses-the-next-turn-report)
  (#71) found a delayed MCP acceptance could suppress an unrelated later
  turn. The flag was replaced with the originating tool's ID in the
  [November 25 delivery plan](../plans/2026-11-25-child-report-delivery.md).
  That fix correctly bound the mark to a call but made the transport of its
  identity Claude-specific. Ur subsequently supplied the same key.
- Reachable now in #372: Pi's direct MCP calls have no such ID, so a final-step
  message that should suppress a report does not. The Pi live test checks
  that an Ox tool runs without an approval but does not check the final-step
  suppression rule. No earlier issue records this failure.

### Evidence

Source trace on the installed Pi 1.5.2, not a simulated absence of metadata:
`createMcpToolDefinition.execute` receives a model tool-call ID and discards
it when invoking `McpClient.callTool`. The latter constructs the actual
request params, with the progress token added by `requestInternal`. Ox's
forwarder passes them untouched. Consequently `handleMCP` gets an empty
`ToolUseID`, and even on a successful `recipient.acceptMessage`, `sendMessage`
returns without posting `told`. Pi's `tool_execution_start` supplies the
normal ID to `report`; `settled` publishes the nonempty final reply as
`UpdateResult`; `report` finds no accepted ID and appends the report. This
trace uses an ordinary direct Ox MCP tool, not a nested call, an interrupted
turn, or a user extension.

### Replacement

Make association of a successful Ox message with its originating tool call a
harness boundary fact, not a property that shared server code assumes about
Claude's MCP wire format. The recipient's goroutine still decides whether
it accepted the message. The sender's goroutine owns the call identity, its
step, and the lifetime of the mark; each harness must supply enough information
to associate those facts for its own calls. For Pi, settle the boundary using
its real call and result events or an explicit call identity supplied by its
adapter. The plan must verify that choice against actual Pi calls, including
failed calls and interrupts. Do not guess a call ID by arrival order, assume
that permission to run is acceptance, or bring back an unqualified turn flag.

The November 25 plan explicitly says, "A call without the ID marks nothing,
and the turn's report is sent." That is the safe fallback for an uncorrelated
call: the alternative silently loses unrelated reports. The replacement
must keep that property as well as the original plan's guarantee that a
mark belongs to its own call and cannot suppress a later turn. It should
remove the dependency on a Claude-only request field in the common reporting
rule and Ur's imitation of Claude as an implicit server contract. It need
not replace report batching, readiness, or session ownership. It touches
MCP dispatch, the harness adapter boundary, report tests, and live coverage
for the three harnesses. User-visible change: a Pi session's valid final-step
message suppresses the extra automatic report as it does for Claude and Ur.

## F2. Live harness tests restate the session creation request

Medium · Plan

Tracked in [#376](https://github.com/kkestell/ox/issues/376).

Each real harness's live check constructs the ordinary `session/create`
request, its own `{session_id}` reply decoding, and its first-turn setup.
Claude's default helper is tied to Claude; the Ur and Pi live cases build
requests independently. Two other Claude live sections restate the request
to observe the creation announcement or choose a worktree. When a shared
server method changes shape, every successful ordinary creation fixture
must be migrated, including fixtures added on concurrent branches.

#373 made the first prompt mandatory and migrated the four live creation
sites then present. #372 subsequently merged a fifth site, whose request
still has no prompt. The real Pi live check now stops at the protocol boundary
before checking any Pi behavior. This is not a Pi/provider failure.

### Places

- `internal/server/live_test.go:84-95` — `live.create`, Claude's normal
  session setup and wait for the first turn.
- `internal/server/live_test.go:540-562` — Claude's local-command section
  creates directly to inspect the first label and its replacement.
- `internal/server/live_test.go:1051-1063` — Claude's worktree section creates
  directly with `worktree: true`.
- `internal/server/live_test.go:1354-1362` — Ur makes a session and consumes
  the first result before checking its turns.
- `internal/server/live_test.go:1575-1582` — Pi creates with the old request
  shape, before the helper that sends a prompt and drives its turns.

### Defects

- #376: both `make live` runs on the harness cleanup failed with
  `session/create: &{Code:-32602 Message:text or images are required}`.
  Claude and Ur passed. The fix to the production method that made this
  possible was correct; the test fixtures missed the change's shared invariant.

### Evidence

The diff of `5afe533` (#373) migrates the Claude and Ur request sites to carry
text. `36dcc70` (#372) adds the Pi site without it. In the audited tree,
`internal/server/methods.go:427-459` calls `checkPrompt` before admission;
`:523-528` returns precisely that invalid-params error when both fields are
absent. This confirms the cause of the already reproduced failure in #376.

### Replacement

One live-test helper for a successful ordinary creation, with the required
first prompt and settings in its arguments, optionally a worktree, and a
returned session ID. The helper owns the wire shape; each live test still
owns what it observes afterward (creation announcement, first result,
idle state, etc.). No new test framework or retries. Protocol tests that
intentionally pass invalid requests or test response shapes should still
construct their requests directly.

This removes four repetitions of the ordinary request and result decoding
and allows changes to normal creation to reach all three harnesses through
one site. The small helper is cheaper than updating multiple fixtures and
having a newly merged harness bypass every live assertion. Fix and run
`make live` as part of #376. No user-visible behavior changes.

## F3. Follow duplicates the scroll view's position

Medium · Rejected

`Follow.state` is separate from SwiftUI's scroll geometry. It drives both the
size-change anchor and visibility of Scroll to Bottom, but a geometry change
alone cannot always change the state. The review of #370 found that these facts
can disagree when a short disclosure opens, and when the iPhone status bar
scrolls the view to the top without reporting the expected scroll phase.

### Places

- `apple/Sources/OxKit/Follow.swift` — `began`, `ended`, `moved`, `opened`,
  `returned`, `holdsBottom`.
- `apple/Sources/Ox/TranscriptView.swift` — scroll phase and geometry handlers,
  bottom-return action, size-change anchor, and Scroll to Bottom overlay.

### Defects

[Transcript scroll review F2 and F3](../reviews/2026-12-04-transcript-chat-scroll.md).
F2 is fixed by promoting `.away` to `.following` when the bottom is in view.
F3 remains [#369](https://github.com/kkestell/ox/issues/369): the status-bar tap
leaves `.following` at the top of the transcript. #368 (past-end opening)
remains unconfirmed with real sessions.

### Evidence

The source still only promotes `.away` on a geometry change, not the reverse.
The earlier review confirmed the status-bar behavior in Simulator. #369 also
records why inferring the opposite transition on any geometry frame did not
work: an intermediate frame of Ox's own scroll back to the bottom flips it
back to away.

### Replacement

Rejected as a structural replacement for now, not as a defect. `Follow` is
also an intent (whether the view should move with changing content), not just
an observed position. A single frame of geometry cannot distinguish an
intentional scroll away from an intermediate frame during a return or a size
change. A geometry-only replacement would remove the information needed to
meet **Following output**. Retain #369 until a reliable observation of the
status-bar scroll or settled position is identified. The current structure is
small and already replaced the previous marker-based estimates; there is no
confirmed simpler owner of both facts yet.

## F4. Pi's configured catalog and discovered catalog differ

Low · Rejected

A model ID and its supported efforts appear in Ox's built-in configuration
and in Pi's actual model registry. #375 shows drift: the configured Sol
provider name and one thinking level differ from those Pi 1.5.2 offers for the
user's login, so Ox leaves Sol out.

### Places

- `internal/config/default.json:82` — curated Sol model ID and efforts.
- `internal/pi/harness.go:31-64,207-243` — discovery and effort checks using
  the configured IDs and Pi's actual answers.
- `cmd/oxd/main.go:280-308` — optional model refusal and withholding.
- `internal/config/config.go:124` — `Withhold` edits the offered catalog.

### Defects

[#375](https://github.com/kkestell/ox/issues/375), confirmed there by Pi's
model and thinking-level queries. No silent substitution of actual settings
was reported.

### Evidence

The [Pi plan](../plans/2026-12-04-pi-harness.md) says, "Model and effort
catalog comes from Ox's configuration, as for Ur". `CheckEfforts` rejects
any configured level not offered by Pi; `checkConfig` leaves that model out.
This matches **Configuration checks** and **Pi sessions**, rather than
launching with Pi's silent fallback. The configured ID and levels do not
match the observed catalog in #375.

### Replacement

Rejected. The configured list is what the user wants Ox to offer, not a
cache asserting everything the provider offers. Replacing it with discovery
would remove curation and change what models and efforts appear. The startup
check already puts runtime capability in Pi's hands and prevents a model or
level mismatch from being accepted. Correcting the built-in data in #375 is
cheaper than removing this deliberate distinction. Keep that issue open.

## F5. Repository checks read worktree registrations unlocked

Low · Rejected

`repository` reads the registration list without `worktreeGit`. The other
readers of registration lists run as part of operations serialized with
checkout and removal. #373 moved `repository` into the pre-admission check
while the checkout itself runs on the admitted session's goroutine. Coral
raised #374, which proposes a read of a partially written registration as
the cause of a possible failed creation or hidden worktree option.

### Places

- `internal/server/worktree.go:46-83` — the registration lock, list and paths
  helpers, which take no lock themselves because they are also used inside
  larger locked operations.
- `internal/server/worktree.go:206-228` — `repository` reads paths without
  the lock.
- `internal/server/create.go:33-49` and `internal/server/methods.go:377-394` —
  the two callers of `repository`, both outside `Server.mu`.
- `internal/server/worktree.go:285-299,354-389,400-440` — the other
  registration readers hold `worktreeGit` for their check/remove/restore.

### Defects

[#374](https://github.com/kkestell/ox/issues/374) is unconfirmed. Earlier
worktree creation defects led to serializing concurrent `git worktree add`
operations, but do not by themselves establish that `git worktree list`
fails when one runs.

### Evidence

A disposable Git repository with a commit and a partial linked-worktree
registration containing its `gitdir` file but not its HEAD or checkout:
`git worktree list --porcelain` succeeded, returning the path, a zero HEAD,
and a prunable registration. An ordinary subsequent `git worktree add`
also succeeded. Both the repository and the worktree were removed. This is
one possible intermediate registration, not a reproduction of #374; it
shows that partial registration alone is insufficient proof of the reported
failure. No further interleavings were chased.

### Replacement

Rejected as unconfirmed. The rule for a read that needs a consistent view
through a later mutation is different from a standalone read that only needs
Git's list of paths. Serializing the pre-admission and workspace-menu reads
with every checkout would also make them wait for slow file copies across
repositories. Keep #374 for a focused reproduction of the actual error,
then decide whether the reader requires a lock or whether its input or
error handling is wrong. No new issue duplicates it.

## Checks run

- Git history, issue and review inspection, and the source traces above.
- Disposable Git registration probe (F5): listing and checkout succeeded;
  did not reproduce #374.
- No code or test edits. No service, harness, or UI tests were run.
