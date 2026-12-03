# Review: older sessions group in the sidebar

## Scope and coverage

Uncommitted changes on `sidebar-older-group` against base `3afbc7c` (`git merge-base origin/main HEAD`): `apple/Sources/Ox/SidebarView.swift`, `apple/Sources/OxKit/{Sidebar,Store,Wire}.swift`, their tests in `SidebarTests.swift` and `StoreTests.swift`, and the new **Older sessions** requirement in `docs/functional-requirements.md`. There is no plan; the change is a prototype the user approved after trying the Mac app live, and the requirement text is the user's, word for word. Checked against the requirement, `AGENTS.md`, `docs/architecture.md` ("Sidebar and transcript"), `docs/protocol.md` (`created_at`), and the open `bug` issues, none of which this change touches.

Gaps:

- No automated test reaches the iPhone sidebar with a session over a day old: `apple/iOS/test.py` runs a real `oxd`, whose sessions are always new. The iPhone look used `scripts/hero.py serve`, whose fixture holds sessions 2900 and 4000 minutes old.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                          |
| -- | -------- | ------------- | -------- | ------ | -------------------------------------------------------------- |
| F1 | High     | Correctness   | Fix      | Resolved | Tapping Older on iPhone opens a session view for the workspace |
| F2 | Low      | Construction  | Fix      | Resolved | A malformed `created_at` silently becomes now                  |
| F3 | Low      | Documentation | Fix      | Resolved | `docs/architecture.md` omits the older group's state           |
| F4 | Low      | Requirements  | Rejected | —      | A session reaching a day old moves only on the next redraw     |

## F1. Tapping Older on iPhone opens a session view for the workspace

High · Correctness · Fix · `apple/Sources/Ox/SidebarView.swift:18`

On iPhone, tapping a workspace's "Older (N)" row does not open the group. It pushes a session view titled "Ox" that shows "Can't Load Session" with the workspace's ID as the missing session. The user cannot open the group from its label, and every tap on it lands on an error screen they must back out of. The Mac is unaffected in the user's live trial.

The Older `DisclosureGroup` carries no tag of its own, so on iPhone the `List(selection:)` row takes the enclosing `ForEach(store.sidebar)` element's ID, the workspace ID, as its selection value. `.selectionDisabled()` sits on the label's `Text` only, not on the row. The tap sets `store.selection` to the workspace ID, and `Store.select` sends `session/get` for it.

### Evidence

A temporary XCUITest (removed afterward) launched the current iPhone build against `scripts/hero.py serve`, scrolled to the first "Older" row (harbor's), and tapped it. The resulting screenshot shows "Can't Load Session — not found: 'ws-harbor'" under a back button. The same probe confirmed that tapping a parent session's row still opens that session.

### Action

Make the Older row unselectable on iPhone at the row itself, so a tap only toggles the group: apply `.selectionDisabled()` to the row the `DisclosureGroup` produces rather than to its label's text, or give it an explicit tag that matches no selection, whichever the iPhone shows working. Confirm with the same look: `scripts/hero.py serve`, the app on a simulator with `-macEndpoint`, tap an Older row, and read the screenshot showing the group open with no navigation. No automated layer reaches this cheaply (see Gaps); the look is the check.

## F2. A malformed `created_at` silently becomes now

Low · Construction · Fix · `apple/Sources/OxKit/Wire.swift:910`

`SessionFields.session(in:)` parses `created_at` with `try?` and falls back to `.now`. A value the parser refuses would put the session among the newest instead of failing the decode the way every other malformed field does, so a format problem would show only as an Older group that never fills. `AGENTS.md` asks for input checked once at the boundary and a clear failure for what is unsupported.

### Evidence

Every form `oxd` emits parses: a fresh session's local time with offset and microseconds (`2026-12-03T13:15:19.752702-06:00`), the store's nine-digit UTC form, and whole seconds (`2026-01-01T00:00:00Z`), each checked with `Date.ISO8601FormatStyle().parse`. The fallback is therefore unreachable in normal use and only hides a future mismatch.

### Action

Decode `created_at` into a `Date` in `SessionFields`'s decoding (a custom `init(from:)` or a throwing parse there), so a malformed value throws a decoding error, and drop the `?? .now`. The existing listing test in `SidebarTests` that checks `C4wYpLfLEVk`'s `createdAt` keeps guarding the parse.

## F3. `docs/architecture.md` omits the older group's state

Low · Documentation · Fix · `docs/architecture.md:536`

"Sidebar and transcript" names `Store.collapsed` as the owner of what the sidebar hides and `sidebarOrder` as the source for Previous and Next Session. The change adds `Store.openOlder`, a second piece of sidebar state with its own owner, and makes `sidebar` split each workspace into its main list and older group. `docs/architecture.md` owns "the owner of each piece of state".

### Action

Extend that paragraph by a clause: `sidebar` splits each workspace's trees into the main list and the older group, `Store.openOlder` holds the workspaces whose group is open, and `sidebarOrder` skips a closed group. Link the requirement rather than restating the day cutoff.

## F4. A session reaching a day old moves only on the next redraw

Low · Requirements · Rejected · `apple/Sources/OxKit/Store.swift:380`

`Store.sidebar` computes the cutoff from the current time when the view reads it, so a session that turns a day old while the sidebar is idle stays in the main list until any listing update or selection change redraws it.

### Action

Rejected: the requirement sets which sessions belong to the group, not the moment they move, and any session activity or click moves them. A timer to move them on the hour would add state no user-visible behavior needs.

## Checks run

- `apple/iOS/test.py 376430E0-3B9E-4594-A3FC-918B17992E32` (iPhone 17 Pro): passed. Not in the implementer's report, so run here.
- A look at the iPhone sidebar against `scripts/hero.py serve`, by screenshot and a temporary XCUITest probe: found F1.
- `make mac-test` and `make ios`: reported passed by the implementer after the last edit; not rerun.

## Verification 1

Uncommitted fixes on base `3afbc7c`, adding `docs/architecture.md` and changes to `SidebarView.swift` and `Wire.swift`. Checks: `make mac-test` (221 tests passed), `apple/iOS/test.py` on iPhone 17 Pro (passed), and the iPhone look repeated with a temporary XCUITest probe against `scripts/hero.py serve`, since removed. The implementer reports `make ios` building and the Mac label checked by screenshot after the last edit.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | On iPhone the Older label is a plain button that calls `toggleOlder`, with `.selectionDisabled()` (`SidebarView.olderLabel`). The probe tapped harbor's "Older (1)": its old session appeared, no session view opened, no "Can't Load Session" appeared, and a second tap closed the group. The screenshot shows the group open in place. |
| F2 | Resolved | `SessionFields.createdAt` is a `Date` decoded by `decodeLine`'s `.iso8601` strategy, and the `?? .now` fallback is gone. That decoder parses all four forms `oxd` emits (offset with microseconds, UTC microseconds, UTC nanoseconds, whole seconds) and throws on a malformed value. The listing test in `SidebarTests` that checks `createdAt` passes. |
| F3 | Resolved | "Sidebar and transcript" now names `sidebar`'s split into the main list and older group, `Store.openOlder`, and `sidebarOrder` skipping a closed group, and links the requirement. |

No new findings. The Mac keeps the plain `Text` label because a click on a disclosure group's label already toggles it there. The iPhone button toggles once per tap, as the probe's second tap confirmed.

## Verdict

`Ready to commit`: F1, F2, and F3 resolved.
