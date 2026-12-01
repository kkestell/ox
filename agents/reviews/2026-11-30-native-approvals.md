# Review: approvals and notifications in Ox.app

## Scope and coverage

Uncommitted changes on `native` against base `7973ac8` (HEAD), checked against `agents/plans/2026-11-30-native-approvals.md`. The working tree holds `macos/` (OxKit, Ox, tests), `README.md`, and `docs/architecture.md`; `oxd`, the protocol, and the web client are untouched. The user's directed departures (approvals attached to the composer, Deny/Allow with a "Tell Claude what to do instead" field, full-width checkmark rows) are not findings. Judged: draft on first edit (sound: the view reads `ApprovalDraft(for:)` until the first change), `Store.canAnswer` (one place decides, views take its answer), and the multi-select control (F1).

Gaps:

- No live run against an isolated `oxd`, and no `--snapshot` of the card or form, so layout (the card's negative bottom padding, the 360-point cap) was read, not seen.
- The notification click and authorization were not exercised.

## Summary

| ID | Severity | Category     | Action | Status | Title                                                  |
| -- | -------- | ------------ | ------ | ------ | ------------------------------------------------------ |
| F1 | Medium   | Correctness  | Fix    | Resolved | Option rows are tap gestures, not buttons              |
| F2 | Low      | Correctness  | Fix    | Resolved | A destroyed session leaves its notification and record |
| F3 | Low      | Construction | Fix    | Resolved | `CardDraft` keeps `choice` beside `reply`              |

## F1. Option rows are tap gestures, not buttons

Medium · Correctness · Fix · `macos/Sources/Ox/ApprovalsView.swift` (`OptionRow`)

The departure says the checkbox is a `Button` with SF Symbols. The code uses an `HStack` with `.onTapGesture` and a checkmark `Image`. Such a row has no button trait, cannot take keyboard focus or Space, and VoiceOver neither announces it nor its checked state. A user answering a question from the keyboard cannot choose an option.

### Evidence

Read `OptionRow`: no `Button`, no accessibility traits. The Other row's `TextField` also sits inside the tap area.

### Action

Make the row a `Button` with `.buttonStyle(.plain)` and `.accessibilityAddTraits(.isToggle)` or `.accessibilityValue(on ? "selected" : "")`. The Other row keeps its `TextField` outside the button's label (a leading button plus the field). No test layer observes this; check by hand with keyboard navigation.

## F2. A destroyed session leaves its notification and record

Low · Correctness · Fix · `macos/Sources/OxKit/Store.swift` (`applyEvent` `.sessionDestroyed`, `notified`)

`notified` holds an approval ID until `approval_answered` or `approval_cancelled` arrives. Destroying a session (or an `oxd` restart) with an approval pending removes the chat but sends no end update the store sees, so the delivered notification stays in Notification Center and its click selects a session that no longer exists.

### Evidence

Traced: `.sessionDestroyed` removes `chats[id]` only; `withdraw` is called solely from `applyToChat(.approvalEnded)`.

### Action

On `.sessionDestroyed`, withdraw the notifications of that session's approvals (the live transcript's `approvals`, or track `notified` as `[approvalID: sessionID]`). Test in `StoreTests` beside `notificationsWithdrawWhenTheApprovalEnds`: destroy a session with a notified approval and expect `withdrawn`.

## F3. `CardDraft` keeps `choice` beside `reply`

Low · Construction · Fix · `macos/Sources/OxKit/ApprovalDraft.swift:5`

The view stores only `reply`; `choice` is set and read inside `send` on a throwaway copy, and `ready`, `pick`, and `type` exist to serve that. The choice is derivable from the button pressed, and `reply` is the one stored fact.

### Evidence

`PermissionCardView.send` copies the draft, applies `pick` or `type`, and asks `response`; the stored draft never holds a `choice`.

### Action

Reduce `CardDraft` to `reply` with `func response(_ choice: Choice, input:)`, where Deny with a nonblank reply denies with it. Keep `ApprovalDraftTests` card cases (readiness, Deny, Other, blank Other) against the new interface.

## Checks run

- `make mac-test`: 93 tests in 9 suites passed.
- `make mac`: built `macos/build/Ox.app`.
- Skipped as unable to observe the change: `make test`, `make e2e`, `make live` (no Go or web code changed).
- Not run: live isolated-`oxd` checks and `--snapshot` captures of the card and form.

## Verification 1

Checked the uncommitted working tree after the fixes. Ran `make mac-test`'s result as reported (94 tests, not re-run) and two `--snapshot` captures through `open -n -W` against an isolated `oxd` (fake harness, temporary socket and database, stopped and removed afterward).

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | `OptionRow` and the Other row's `Check` are `Button(.plain)` with `.isToggle`/`.isSelected` traits; the Other field sits outside the button. |
| F2 | Resolved | `.sessionDestroyed` withdraws each notified approval of the session (`notified` is now approval to session); `destroyingASessionWithdrawsItsNotifications` covers it. |
| F3 | Resolved | `CardDraft` holds only `reply`; `response(_ choice:input:)` denies with the reply or "Denied by user". |

Snapshots: the permission card shows Deny and Allow, with Allow the accent-coloured default button. The question form shows Decline, Back, and Next, with Next in the accent colour, dimmed because no option is chosen yet and it is disabled. No new findings.

## Verdict

Ready to commit.
