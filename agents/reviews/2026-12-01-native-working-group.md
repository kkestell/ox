# Working group in Ox.app

## Scope and coverage

Uncommitted changes on `native` against base `24b2b63` (`git merge-base origin/main HEAD`), checked against `agents/plans/2026-12-01-native-working-group.md`. The plan's two assumptions stand as written.

Gaps:

- The expanded layout was reviewed from source only; `--snapshot` cannot click the header.
- No children started (contained change, macOS client only).

## Summary

| ID | Severity | Category    | Action | Status | Title                                                        |
| -- | -------- | ----------- | ------ | ------ | ------------------------------------------------------------ |
| F1 | Medium   | Correctness | Fix    | Open   | A tool result after a mid-turn prompt never settles its tool |
| F2 | Low      | Simplicity  | Fix    | Open   | `Timed.init` defaults its time to the epoch                  |

Departures from the plan, judged:

- `Timed` wrapper: sound. One decoding point for `time`, and `Inbound.update` and the snapshot history share it. F2 is its only blemish.
- Reusing the tail's row id: sound. Ids stay unique (a closed tail's id goes to the chunk that replaces it, the new tail takes a fresh id), and rows absorbed into a group keep theirs.
- `parked` closing the reply: sound, and required. Otherwise the chunker stays open and the next `text_delta` would remove the wrong last row.
- Dropping the `tools`/`running` indexes: causes F1.

Not a finding: the collapsed layout and header match the plan. Read from source, the expanded layout draws the header, a rule, then `items + final` through `RowView` with the usual gaps. `Latest` applies `lineLimit(3)` through the environment, so each Markdown block is limited to three lines, not the whole reply; a chunk is normally one block.

## F1. A tool result after a mid-turn prompt never settles its tool

Medium · Correctness · Fix · `macos/Sources/OxKit/Transcript.swift:119`, `:246`

A prompt taken mid-turn (a queued prompt, a message, or reports) closes the open group. The turn continues, so the `tool_result` for a tool started before the prompt arrives afterwards. `toolResult` searches only the open group's items, or `rows` when none is open, so it finds nothing and returns. The tool stays `.running` for the rest of the session, inside a closed group. `stopTools` has the same scope, so `result`, `exited`, and `parked` do not stop it either. Before this change the global `tools` and `running` indexes handled this.

### Evidence

A probe test applied `prompt`, `toolUse(a)`, `prompt`, `toolResult(a)`. The tool's outcome was `.running`; `.done` was expected. The probe is removed.

### Action

Look the tool up across the transcript, not only the open container: search `rows`, and the `items` of every `.work` row. Make `stopTools` do the same, or only the group the prompt closed. Prefer one `editTool(id:)` helper over restoring the indexes, so one search rule serves both. Test, in `TranscriptTests`: a `toolResult` arriving after a mid-turn `prompt` settles the tool in the closed group; a `result` after it leaves no `.running` tool. Add the case to the existing end-of-turn cases.

## F2. `Timed.init` defaults its time to the epoch

Low · Simplicity · Fix · `macos/Sources/OxKit/Wire.swift:188`

`Timed(_:at:)` is public and defaults `time` to 1970. Only tests call it, and the plan requires a missing time to be refused. A default hides a test that forgets the time.

### Action

Drop the default; the tests already pass a time.

## Checks run

- `make mac-test` on the final tree: 113 tests passed.
- A probe test for F1, removed after the run.
- Not run: `make e2e`, `make live`, and the Go tests; the change touches no `oxd` or web code. The expanded state was not seen in a snapshot.

## Verification 1

Checked the working tree after the fixes. `make mac-test`: 114 tests passed.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | `setTools(where:to:)` searches every work group; `toolResult` and `stopTools` both use it; `aToolResultAfterAMidTurnPromptSettlesItsTool` covers it |
| F2 | Resolved | `Timed.init(_:at:)` has no default time |

No new findings.

## Verdict

Ready to commit.
