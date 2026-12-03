# Review: let sessions archive the sessions they started

## Scope and coverage

Reviewed the uncommitted working tree on branch `agent-archive-tools` against
base `aeeb72d` (`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-12-03-agent-archive-tools.md`. The tree changes
`internal/server/mcp.go`, `internal/server/mcp_test.go`,
`internal/agent/agent.go`, `cmd/ox-mcp/main_test.go`,
`apple/Sources/OxKit/Wire.swift`, `apple/Tests/OxKitTests/WireTests.swift`,
`docs/functional-requirements.md`, `docs/protocol.md`, `docs/orchestration.md`,
and `skills/{pipeline,research,review,sweep}/SKILL.md`. The plan's step 8
(`.claude/skills` and `AGENTS.md`) is deliberately left for a later commit on
`main`, as the plan says.

Traced: the tool dispatch in `mcp.go` (calls run on the connection's goroutine,
not the caller's); `session.archive` and `hold` in `archive.go` (the archive
holds only the target's descendants, so it cannot wait on the caller, which is
never beneath a session that reports to it); `session.stop` (parks without an
`exited` update, so archiving sends the caller no report); `unarchiveLocked`
(its `parent session is archived` refusal cannot reach the tool, since a
child's parent is the running caller); `reportsTo`, which reads fields fixed at
creation.

The requirement text in `docs/functional-requirements.md` matches the plan's
Requirement changes word for word, placed after **Sessions can start top-level
sessions**. The user's answers hold: direct reports only, and the requirement
text as written.

Gaps:

- No concern-reviewer child sessions: the change adds two tool handlers over
  existing archive code and no new state, timer, or harness driving, so each
  concern was checked here.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                  |
| -- | -------- | ------------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Low      | Documentation | Fix      | Resolved | Orchestration guide restates what archiving does     |
| F2 | Low      | Intent        | Rejected | —      | Ox.app tool list gains the two tools beyond the plan   |
| F3 | Low      | Intent        | Rejected | —      | Sweep keeps its surveyors when the user picks no fixes |

## F1. Orchestration guide restates what archiving does

Low · Documentation · Fix · `docs/orchestration.md:40`

The new sentence "A session archives each session it started once that one has
sent its final reply and will be sent nothing more, which stops it and the
sessions beneath it and leaves them out of `list_sessions`" restates what
archiving does, a fact `docs/protocol.md` (`session/archive`, and the new
`archive_session` entry) and the requirements own. The plan asked this document
only to name the tools and say when to archive.

### Evidence

`docs/orchestration.md:40-43` in the diff; `docs/protocol.md` "Tools" carries
the same behavior and links `session/archive`.

### Action

Drop the clause ", which stops it and the sessions beneath it and leaves them
out of `list_sessions`", ending the sentence at "nothing more." The paragraph
already links the tools to `protocol.md#tools`. No test; `dprint check` after
the edit.

## F2. Ox.app tool list gains the two tools beyond the plan

Low · Intent · Rejected · `apple/Sources/OxKit/Wire.swift:1031`

The implementer added `archive_session` and `unarchive_session` to Ox.app's set
of Ox tool names, which the plan did not list.

### Action

Rejected: the set decides how Ox.app labels an Ox tool call. Without the
addition, the new calls would show as raw `mcp__ox__archive_session` while
every other Ox tool shows as, for example, `CreateSession`. The change is
display-only, `WireTests.toolNames` covers it, and the screenshot
(`/tmp/ox-archive-session.png`) shows the row as "ArchiveSession <id>". It
belongs in this change.

## F3. Sweep keeps its surveyors when the user picks no fixes

Low · Intent · Rejected · `skills/sweep/SKILL.md:89`

The sweep skill archives the surveyors and fixers only in Check. A sweep where
the user picks no findings to fix never reaches Check, so its surveyors stay in
the list.

### Action

Rejected: the plan placed the step in Check, and the built-in instruction in
`agent.Sessions` tells every agent to archive the sessions it started once it
will send them nothing more, which covers this path. Keeping it costs a
leftover session the user can archive; restructuring the skill's ending costs
more than that.

## Checks run

- `make test`: passed (run by this review and by `/ox-dev-work` on the final
  tree).
- `make mac-test`: passed, 219 tests (run by this review and by
  `/ox-dev-work`).
- `dprint check`: passed.
- `make live` (by `/ox-dev-work`, twice): `TestLiveUr` passed both times.
  `TestLive` failed one section per run, each of which passed in the other run:
  run 1 at `TestLive/interrupt` (`live_test.go:655`, no `result` within 3
  minutes), recorded as #345; run 2 at `TestLive/no_Claude_Code_worktrees`
  (`live_test.go:1266`, Haiku called the disallowed `EnterWorktree`), recorded
  as #346. Both attributions hold: the diff touches neither interrupts, prompt
  delivery, nor `--disallowedTools` (`internal/claude/claude.go:83` is
  unchanged). The only change reaching Claude's process is the longer
  `--allowedTools` list and the appended `agent.Sessions` text, neither of which
  enters either path. Every other section passed in both runs.
- Ox.app look (by `/ox-dev-work`): `/tmp/ox-archive-session.png`, read by this
  review. A live Haiku session in manual mode started a child and archived it
  with no approval prompt; the row reads "ArchiveSession 7CkmgHtHWM9", and the
  child is gone from the sidebar.

## Verification 1

Checked the same uncommitted tree on base `aeeb72d`. The only file changed
since the review is `docs/orchestration.md`. Ran `dprint check`: passed. No
other check observes a one-clause doc edit, so the review's earlier checks
stand.

| ID | Status   | Evidence                                                                                                   |
| -- | -------- | ---------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `docs/orchestration.md:40-42` ends the sentence at "nothing more."; the restated effect of archiving is gone |

No new findings.

## Verdict

Ready to commit.
