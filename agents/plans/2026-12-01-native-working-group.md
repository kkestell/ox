# Fold a turn's work into a Working group in Ox.app

## Goal

Ox.app's transcript shows every reasoning stretch, tool call, and intermediate
reply of a turn as a flat list. Fold them into one collapsible group per turn.
Collapsed, it shows a header ("Working for 21s", a chevron), a rule, and the
latest item under the rule. Expanded, it shows every item. When the turn ends,
the header reads "Worked for 2m 30s" and the final reply replaces the latest
item under the rule. macOS client only: no `oxd`, protocol, or persistence
change.

## Related code

- `macos/Sources/OxKit/Transcript.swift` — builds `rows` from updates; `Row.id`
  is `rows.count`; the reply's open tail is always `rows.last`.
- `macos/Sources/Ox/TranscriptView.swift` — `TranscriptView` lays out rows,
  `gap(above:after:)` spaces them, `RowView` and `ToolView` draw them, and
  `working` reads `rows.last`.
- `macos/Sources/OxKit/Wire.swift` — `Update` decoding, `Inbound.update(id,
  update)` (line ~139, ~471); `time` is not decoded.
- `macos/Sources/OxKit/Store.swift` — `apply(_:from:)` feeds `Transcript.apply`.
- `macos/Tests/OxKitTests/TranscriptTests.swift`, `WireTests.swift`,
  `ConnectionTests.swift` — existing cases; fixtures `stream.jsonl` and
  `get.jsonl` carry `time`.
- `docs/protocol.md` "Session updates" — `time` is publication time; a recorded
  reply's `text_delta` carries its first fragment's time.

## Decisions

- **Times.** `Inbound.update` and the snapshot's history carry each update's
  `time` as a `Date`; `Transcript.apply(_ update:, at time: Date)` takes it. A
  history entry and its live update carry the same `time`, so both build the
  same durations. Nothing else reads `time`.
- **Group shape.** A new `Row.Kind.work(Work)` where `Work` holds `started: Date`,
  `ended: Date?`, `items: [Row]`, and `final: [Row]`. `ended == nil` is "working";
  `final` is empty until the turn ends, so a running group cannot hold a final
  reply. `Row.id` comes from a counter, not `rows.count`, so rows keep ids when
  they move between `items` and `final`. The open group is always the last
  element of `rows`; one private helper gives the container that reply, reasoning,
  and tool mutations append to, so the reply tail is the last element of that
  container.
- **Creating the group.** The first `reasoning_delta` or `tool_use` after a
  prompt creates the group and absorbs the turn's reply rows already shown (the
  rows after the last `.input`). A turn with no reasoning or tool call never
  has a group: its reply is shown as today.
- **`started`.** The time of the turn's `prompt` update (stored as `turnStart`,
  cleared when the group closes). A turn without a prompt (Claude's own
  scheduled or background turn) starts at its first item's time.
- **Closing.** `result`, `exited`, `parked`, and a following `prompt` (a queued
  prompt taken mid-turn, a message, or reports) each close the open group:
  `ended` is that update's time, and the trailing `.reply` / `.replyTail` rows
  of `items` move to `final`. A new prompt then starts a new turn. A failed
  result's or exit's error row stays a top-level row after the group. A stopped
  or failed turn reads "Worked for …"; its trailing reply, if any, is its final.
- **Elapsed.** `ended - started` while closed. While open, the header reads
  `TimelineView(.periodic(from: .now, by: 1))` against `started`, so a running
  history-loaded turn ticks from its real start. `formatDuration` in OxKit:
  `45s`, `2m 30s`, `1h 5m`, rounded down, never negative.
- **Display.** Header: `chevron.right` SF Symbol rotating 90° when expanded,
  `.secondary` "Working for 21s" / "Worked for 2m 30s", the whole header a
  button, then `Divider()`. Collapsed and open: the last item of `items` under
  the rule (tool row as `ToolView`; reasoning as its "Reasoning" label; reply
  text limited to three lines). Collapsed and closed: `final` under the rule.
  Expanded: every item, then `final`. A closed group with an empty `final`
  draws the header only, no rule. Expansion is `@State Set<Int>` of group row
  ids in `TranscriptView`, because `LazyVStack` recycles row views; it resets
  with the view, which `.id(id)` already recreates per session.
- **Working indicator.** `working` reads the last item of the open group
  instead of `rows.last`. Same outcome as today.
- **Gaps.** `gap` is generalized to take an item sequence so the group's
  `items` space the same way as top-level rows.
- **Requirements, Settings, Settling, Process I/O, Claude Code, Trust.** None
  touched. The Ownership concern is `Transcript`'s alone: it owns the open group,
  `turnStart`, and the id counter; no timer is stored, the view's
  `TimelineView` owns the tick and ends with the view.
- **Construction.** `ended == nil` and `final.isEmpty` hold together by
  closing being the only operation that sets both.

## Check your assumptions

1. **A turn with no tool call or reasoning has no group.**
   - **Plan:** A plain reply shows as it does today, with no "Worked for"
     header. Folding has nothing to fold.
   - **Alternative:** Every turn shows "Worked for 3s" over its reply, at the
     cost of a header on every chat answer.
2. **Failed, stopped, and exited turns show "Worked for …" too.**
   - **Plan:** Their group closes like any other, and the error stays
     visible below it, not folded.
   - **Alternative:** A distinct "Stopped after …" header, at the cost of more
     states to learn.

Everything else (mid-turn prompts closing the group, expansion state, text
limits) the plan decides; the user can reverse any of it.

## Test plan

- Grouping, `TranscriptTests`: the existing `historyAndStreamBuildTheSameRows`
  gains the `.work` kind and asserts the fixture's tool and reasoning sit in one
  closed group with the reply in `final`, and equal rows from stream and history.
- New cases in the same file, built through `apply(_:at:)`: a text-only turn has
  no group; text before the first tool is absorbed; a tool result settles inside
  the group; `result`, error `result`, `exited`, `parked`, and a following
  `prompt` each close it with `ended` set and trailing reply moved to `final`; an
  open group has empty `final`; two turns make two groups; row ids stay unique
  after the move.
- `formatDuration` and `time` decoding: `WireTests` (a `time` string decodes;
  a missing one is refused as the protocol never omits it).
- View: checked by hand with `make mac` and `--snapshot` against a running
  `make dev` session (collapsed running, collapsed closed, expanded). No test
  observes SwiftUI layout.

## Implementation plan

1. `Wire.swift`: decode `time`; add it to `Inbound.update` and the snapshot's
   history; fix call sites in `Store.swift` and tests.
2. `Transcript.swift`: `Work`, `.work` kind, id counter, `apply(_:at:)`,
   group creation and closing, container helper, `formatDuration`.
3. `TranscriptView.swift`: `WorkView`, expansion state, generalized `gap`,
   `working`.
4. `TranscriptTests.swift`, `WireTests.swift`: cases above; adapt the
   `switch` over `Row.Kind` in the existing test.
5. `docs/architecture.md` "macOS app": one sentence that the transcript groups a
   turn's work, if the section lists transcript rows.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md` ("macOS app"): the transcript groups each turn's work
  under a header timed from the updates' `time`, if the section describes
  rows.
