# Status icons in Ox.app's sidebar and tool rows

## Scope and coverage

Reviewed the uncommitted changes on `ox-app-status-icons` against base
`7574d57` (`git merge-base origin/main HEAD`), with the working tree as it stood
at review: changes to `docs/functional-requirements.md`,
`macos/Sources/Ox/SidebarView.swift`, `macos/Sources/Ox/TranscriptView.swift`,
`macos/Sources/OxKit/{Store,Transcript,Wire}.swift`, and the three OxKit test
files. Plan: `agents/plans/2026-12-01-ox-app-status-icons.md`.

The change is contained in Ox.app's views and OxKit's derived state. It adds no
state owner, request, or stored field, so no concern reviewers were started.

What was checked:

- **Intent.** The "Tool calls" requirement carries the plan's new text word for
  word, reflowed by dprint. No other requirement changed. Each icon matches the
  plan's mapping for sidebar rows and tool rows.
- **Construction.** Waiting is derived, not stored: `Tool.status(awaiting:)`
  holds the rule once, and `Store.awaiting(_:)` reads `Store.waiting(_:)`, the
  same source the approval cards read. An answer in flight leaves both the card
  and the orange row at once, and a refused answer brings both back.
- **Equatable views.** `RowView.==` compares `awaiting`, a `Set<String>` value
  computed in `DetailView` from the store and passed down. The two sides of `==`
  hold the sets from the old and new renders, so an approval arriving or ending
  changes the comparison. `SessionRow` uses the synthesized `==` over `Session`,
  which includes `state`, `archived`, and `pinned`. `Latest` and `WorkView` are
  not `Equatable` and re-render with their parent.
- **Claude Code and Ur.** Claude's `can_use_tool` carries `tool_use_id`
  (seen live below, and in the recorded fixture). Ur's shell request carries it
  (`internal/ur/engine/turn.go:231`).

Gaps, for a by-hand check:

- A tool row inside an expanded, running Working group going orange when an
  approval arrives, then back to running when it is answered. This is the
  `RowView.equatable()` path; the live check below observed only the collapsed
  `Latest` row, because the review session has no accessibility access to click
  the group open.
- Pinned and background sidebar rows.

## Summary

No findings.

## Checks run

- `macos/test.sh`: 154 tests in 11 suites pass, including
  `toolWaitsWhileItsApprovalWaitsOnTheUser`,
  `onlyARunningToolWithAWaitingApprovalWaits`, and the approval decoding test.
- `macos/build.sh`: builds.
- `dprint check`: passes.
- Live, against this worktree's `make dev` `oxd`: a Haiku session in Manual
  asked to `touch` a file.
  - `--snapshot` with the session selected while the approval waited: the
    sidebar row and the tool row both show an orange filled circle; a parked
    session shows an empty circle.
  - After allowing it: the sidebar row shows a grey filled circle (idle).
  - With Ox.app left open, a second `touch` prompt: the tool row turned orange
    when the approval arrived, and after it was allowed the row in the finished
    group shows a grey filled circle.
- `make test`, `make e2e`, `make live`: skipped; none of them builds or drives
  Ox.app.

## Verdict

Ready to commit. The by-hand checks under Gaps remain for the user.
