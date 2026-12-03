# Let sessions archive the sessions they started

## Goal

An orchestrating session leaves every child and started top-level session it
used in the session list until the user archives them by hand. Add two Ox tools,
`archive_session` and `unarchive_session`, that let a session archive and
unarchive the sessions that report to it, without an approval prompt, and tell
every session, in Ox's built-in instructions and in the orchestration skills, to
archive the sessions it started once it is done with them.

## Related code

- `internal/server/mcp.go` — the `tools` table, its call functions, and
  `approvedTools()`, which hands every tool's name to the harness as
  pre-approved.
- `internal/server/archive.go` — `session.archive`, run on the target's
  goroutine, which holds the family, refuses a busy member with `agent.ErrBusy`,
  and stops every member; `Server.unarchiveLocked`, run under `Server.mu`.
- `internal/server/methods.go` — `archiveSession` and `unarchiveSession`, the
  `session/archive` and `session/unarchive` handlers the tools mirror.
- `internal/server/report.go` — `session.reportsTo()`: a child's parent, or the
  creator of a top-level session another session started. Both fields are fixed
  at creation.
- `internal/server/session.go:329` — `Approved: approvedTools()` reaches Claude as
  `--allowedTools mcp__ox__<name>` (`internal/claude/claude.go`).
- `internal/ur/engine/turn.go` `next` — Ur runs any tool its forwarder `offers`
  (learned from `tools/list`) without asking.
- `internal/agent/agent.go` `Sessions` — the shared session instructions both
  `internal/claude/claude.go` `systemPrompt` and
  `internal/ur/engine/instructions.go` append.
- `skills/{pipeline,research,review,sweep}/SKILL.md` — user orchestration skills
  that start children; `skills/handoff/SKILL.md` starts a successor that carries
  on.
- `.claude/skills/ox-dev-{plan,review,work,sweep}/SKILL.md` — dev workflow skills
  that start children.
- `internal/server/mcp_test.go` `TestArchive` — builds a user-created session `a`,
  its child `k`, grandchild `g`, and bystander `b`, with `fromA` attached to `a`.

## Decisions

- **Targets.** A caller may archive or unarchive exactly the sessions that report
  to it: `target.reportsTo() == caller.id`, its direct children and the
  top-level sessions it started. Archiving one archives every session beneath
  it, as `session/archive` does. A grandchild is its own parent's to archive,
  and is refused. The caller itself is refused by the same rule, with no special
  case (it is never free during its own call, so archive would only ever answer
  busy). An archived caller cannot be calling: archive needs every member idle.
- **One rule.** A helper `reporterOf(s, caller, id) (*session, error)` in
  `mcp.go` looks the target up under `Server.mu` and applies the rule; both
  tools call it. `reportsTo()` reads fields fixed at creation, so the check
  needs no post.
- **Names and arguments.** `archive_session` and `unarchive_session`, each
  taking `session_id`, the name `session/archive` and `session/unarchive` use
  for the same value.
- **Descriptions** (the model reads these):
  - `archive_session`: "Archive a session you started, a child or a top-level
    session, with every session beneath it, once you will send it nothing more.
    Archiving stops its process, keeps its transcript, refuses messages to it,
    and leaves it out of list_sessions. A session that is not idle, or has one
    beneath it that is not, is refused; archive it after its turn ends."
  - `unarchive_session`: "Unarchive a session you archived, a child or a
    top-level session you started, with every session beneath it, named by the
    session ID archive_session took. It stays parked until a message starts
    it."
- **Flow.** `archive_session`: decode, `reporterOf`, then `target.post(func() {
  respond(text, target.archive(false)) })`, answering `session not found` when
  the post fails. The archive runs on the target's goroutine and holds only the
  target's descendants, never the caller, so it cannot wait on the caller's
  goroutine. `unarchive_session`: decode, then under `Server.mu` apply the rule
  and call `s.unarchiveLocked(id)`, as `unarchiveSession` does; it posts
  nothing.
- **Results and refusals**, in check order:
  - arguments that do not decode, or a blank `session_id`: `session_id is
    required`;
  - no such session: `session not found`;
  - a session that does not report to the caller: `not a child of yours or a
    top-level session you started`;
  - `archive_session` on a family with a member that is not free:
    `agent.ErrBusy` becomes `the session or one beneath it is busy; archive it
    after its turn ends`;
  - shutting down: `daemon is shutting down`; a store failure: its error.
  - Success: `Archived <id>.` / `Unarchived <id>.` Archiving an archived family
    and unarchiving an unarchived one succeed, as the methods do.
  `unarchiveLocked`'s `parent session is archived` cannot reach the tool: a
  child's parent is the running caller.
- **Approval.** Adding the two entries to `tools` is the whole of it:
  `approvedTools()` passes them to Claude's `--allowedTools`, and Ur never asks
  for an Ox tool. Nothing else changes.
- **Requirements.** Adds **Sessions can archive the sessions they started**.
  **Archiving a session** holds unchanged: the tool runs the same
  `session.archive`, so its busy refusal, stopped processes, and `session/archived`
  broadcasts are identical, and Ox.app sees an agent's archive exactly as a
  user's. An archive in flight when the caller's connection drops still
  completes on the target's goroutine; the model sees the tool fail, and
  `list_sessions` shows the outcome. A user and an agent archiving or
  unarchiving the same family at once are independent requests whose every
  order is valid. **Session reports**: a report an archived session made before
  it stopped is still delivered, as today.
- **Ownership.** No new state. Archive stays with the target's goroutine and
  unarchive with `Server.mu`.
- **Instructions.** Append to `agent.Sessions`, so Claude and Ur both get it:
  "When a session you started has sent its final reply and you will send it
  nothing more, archive it with `archive_session`. That stops it and the
  sessions beneath it and leaves them out of `list_sessions`; `unarchive_session`
  brings one back by its session ID."
- **Skills.** Each skill archives its children at the point it will send them
  nothing more:
  - `skills/pipeline`: in 4. Integrate, after the commit, archive the planner,
    worker, and reviewer.
  - `skills/research`: once the answer is written, archive every child.
  - `skills/review`: in Finish, archive the reviewer and any fixer child it
    started (an author session it did not start is not its to archive).
  - `skills/sweep`: in Check, after the last failure is resolved, archive the
    area children and fixers.
  - `skills/handoff`: unchanged; its successor carries the work on.
  - `.claude/skills/ox-dev-plan` and `ox-dev-review`: in Child sessions, archive
    each child once its answer has been confirmed or decided.
  - `.claude/skills/ox-dev-work`: archive the part children once their changes
    are integrated and the checks pass.
  - `.claude/skills/ox-dev-sweep`: at the end of step 11, archive the children
    alongside removing their worktrees.
  The `.claude/skills` edits are workflow work and land straight on `main` in
  their own commit, pushed after this change's pull request merges, so no agent
  is told to call a tool its `oxd` lacks. `skills/` ships to users and lands in
  the pull request.
- **Peer change.** Planned against current `main`. Worktree `bijMa9qnzLY`
  (branch `keep-sessions-visible`) turns `archive(auto bool)` into `archive()`
  and drops `familyIdleLocked`, `errNotIdle`, `autoArchive`, and `activeAt`. The
  tools call only `archive` and `unarchiveLocked`; whichever lands second
  rewrites `archive(false)` as `archive()`.

## Check your assumptions

1. **Agents archive the sessions they started, without asking.**
   - **Plan:** A session can archive and unarchive its children and the
     top-level sessions it started, with no approval prompt, and Ox tells every
     agent to do so once it is done with them. Proposed requirement, under
     Sessions working together: "**Sessions can archive the sessions they
     started.** A session can archive its child sessions and the top-level
     sessions it started, with the sessions beneath them, as the user can from a
     session's menu, and unarchive them, without an approval prompt. Ox refuses
     any other session, and a session with one beneath it that is still working,
     and the agent gets the reason."
   - **Alternative:** Let a session archive any session beneath it, including a
     grandchild directly. That lets a parent tidy past a child that forgot to,
     at the cost of a parent stopping work its child still directs.
2. **Archive the dev workflow's own children.**
   - **Decided:** yes, add the sentence. The request names the skills and built-in instructions only. The
     most frequent children are the plan, work, and review sessions
     `AGENTS.md` ("Workflow") has the top-level agent start, which no skill
     covers; the built-in instruction reaches them only in general terms.
   - **Alternative:** Also add to `AGENTS.md` step 8: "After the merge, it
     archives the sessions it started for the change." This is one sentence of
     workflow work on `main`, landed with the `.claude/skills` edits.

## Test plan

- Server, `TestArchive` in `internal/server/mcp_test.go`, through `fromA`:
  - `archive_session` on `k` while `g` waits on an approval (the existing busy
    grandchild step) is refused with the busy text, and nothing is archived.
  - Once idle, `archive_session` on `k` returns `Archived <k>.`, and clients get
    `session/archived` for `k` and `g`; `unarchive_session` on `k` returns
    `Unarchived <k>.` with `session/unarchived` for both.
  - `fromA` is refused with the not-yours text for `g`, `b`, and `a`, and with
    `session not found` for an unknown ID; a blank `session_id` with `session_id
    is required`.
  - A top-level session `a` starts with `create_top_level_session` (`worktree:
    false`) is archived and unarchived by `fromA`.
- No harness test: approval comes from the existing `tools` table, which both
  harnesses already consume whole.

## Implementation plan

1. `internal/server/mcp.go`: add `archive_session` and `unarchive_session` to
   `tools` after `read_session`, with the descriptions and schemas above; add
   `reporterOf`, `archiveSessionTool`, and `unarchiveSessionTool`, and the two
   new error values.
2. `internal/agent/agent.go`: append the archive sentence to `Sessions`.
3. `internal/server/mcp_test.go`: the `TestArchive` cases above.
4. `docs/functional-requirements.md`: add the approved requirement after
   **Sessions can start top-level sessions**.
5. `docs/protocol.md` ("Tools"): entries for `archive_session` and
   `unarchive_session` after `read_session`, with arguments, results, and
   refusals as above, linking `session/archive` for what archiving does.
6. `docs/orchestration.md` ("What Ox gives you"): name `archive_session` and
   `unarchive_session` in the tool sentence, and that a session archives the
   sessions it started once done with them.
7. `skills/pipeline`, `research`, `review`, `sweep` `SKILL.md`: the archive step
   each gets above.
8. Separately, after the pull request merges, on `main`: the four
   `.claude/skills/ox-dev-*` edits (and the `AGENTS.md` sentence if question 2
   is taken), committed alone.

## Requirement changes

- **Added:** **Sessions can archive the sessions they started.** A session can
  archive its child sessions and the top-level sessions it started, with the
  sessions beneath them, as the user can from a session's menu, and unarchive
  them, without an approval prompt. Ox refuses any other session, and a session
  with one beneath it that is still working, and the agent gets the reason.

## Documentation updates

- `docs/protocol.md` ("Tools"): the two tools.
- `docs/orchestration.md` ("What Ox gives you"): the tool list and when to
  archive.
