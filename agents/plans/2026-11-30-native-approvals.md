# Tool approvals and notifications in Ox.app

## Goal

Ox.app (`macos/`) shows a session waiting on an approval as "working" and can
only be answered in the web UI. Add what the web client offers: pending
approvals at the bottom of the transcript, answered as a permission card or an
AskUserQuestion form, plus a macOS notification when a session asks for one
while the user is elsewhere. The app sends `session/approve` and reads the
`approval`, `approval_answered`, and `approval_cancelled` updates and
`session/get`'s `approvals`. `oxd` and the protocol do not change.

Base: the committed `macos/` tree of `agents/plans/2026-11-30-native.md` and
`agents/plans/2026-11-30-native-composer.md`.

## Related code

- `cmd/ox/web/src/ApprovalRequest.tsx` — the behavior to match: card with
  Allow / Deny / Other (a typed reply denies with it, "Denied by user" for a
  bare Deny), the form's `answerOf`, Next gated on the shown question, Submit on
  the last, Decline from any, answers `{...input, answers: {questionText: answer}}`.
- `cmd/ox/web/src/sessionControl.ts` (`answering`, `waiting`, `cardDrafts`,
  `formDrafts`, `endApproval`, `reconcileApprovals`, `approve`) — in-flight
  answers hide the approval and return it with its draft on refusal; drafts
  end when the approval is no longer pending.
- `cmd/ox/web/src/toolInput.ts` — `toolSubject`, `toolInputJSON`, `questionsOf`.
- `cmd/ox/web/src/snapshot.ts` — `approval` appends; `approval_answered` and
  `approval_cancelled` remove by `request_id`; `session/get` replaces the list.
- `docs/protocol.md` — "Approval lifecycle", `session/approve` (`-32003` for an
  approval no longer pending), `session/get` (`approvals`: `request_id`,
  `request`).
- `internal/fake/fake.go` — a prompt `approve <tool> <input JSON>` makes the
  fake harness ask for that approval, so `make dev` reaches every card and form.
- `macos/Sources/OxKit/Wire.swift` — `Request` (params are `[String: String]`,
  too narrow for `response`), `Update` (decodes `approval*` to `.other`),
  `Snapshot`, and `toolSubject`'s field list (`subjectFields`).
- `macos/Sources/OxKit/Store.swift`, `Chat.swift`, `Transcript.swift` — owners
  of the link, per-session chat, and the live transcript.
- `macos/Sources/Ox/TranscriptView.swift`, `MarkdownView.swift` — where the
  approvals go and how Markdown renders.
- `macos/Tests/OxKitTests/StoreTests.swift`, `Support.swift` (`Peer`) — tests
  drive a `Store` over a socket pair.

## Decisions

- **Requirements.** Approvals: Permission requests (on the selected session,
  from `session/get` and updates, in every state of the transcript load),
  Permission modes (the app shows what oxd publishes; Auto publishes nothing),
  Allow and Deny, Questions from Claude, Approvals wait, One answer per
  approval. Also Only the user sends (the app sends `session/approve` only on
  Submit, Allow, Deny, or Decline), Actions show at once, Every request settles,
  Lost connection. Lifecycle:
  - In flight: the approval leaves the list (`answering`) and returns with its
    draft if refused.
  - Reply lost: `.closed` clears `answering`; the approvals come back from
    `session/get` on reconnect, still pending or gone.
  - Navigation away and back: drafts live in `Chat`, so they survive; the
    approval list reloads from `session/get`.
  - Second client answers: `approval_answered` removes it; a late answer from
    this app gets `-32003`, shown as the chat's error, and the approval is
    already gone.
  - Parking or exit: oxd withdraws approvals (`approval_cancelled` before
    `idle`/`exited`); the app removes them.
  - Independent requests: one answer per approval is in flight at a time, but
    several approvals may be answered concurrently, as the web allows. Replies
    match by `RequestID`.
- **Settings, Process I/O, Claude Code.** Not touched. The app relies only on
  the protocol's Approval lifecycle. The Ur shell approval has the same shape
  (`tool_name: "shell"`, `input.command`) and goes through the same card;
  `Wire.swift` already labels it Bash.
- **Settling.** `session/approve` ends by its reply or `.closed`. A failure's
  message shows in the session's `chat.error`, as other refusals do.
- **Construction.**
  - `JSONValue` (`OxKit/JSONValue.swift`): `null`, `bool`, `number(Decimal)`,
    `string`, `array`, `object([String: JSONValue])`, `Codable`, `Sendable`,
    `Equatable`. An approval's `input` and the answer's `updatedInput` are
    `JSONValue.object`, so Allow sends the input back exactly as received
    (Decimal keeps the digits of large numbers). `Request` params become
    `JSONValue`, replacing `[String: String]`.
  - `Approval { id: String, tool: String, input: [String: JSONValue] }`, decoded
    from `request_id` and `request.tool_name` / `request.input`. Update gains
    `.approval(Approval)` and `.approvalEnded(String)` (`approval_answered` and
    `approval_cancelled` both end it, as in `snapshot.ts`). `Snapshot` gains
    `approvals: [Approval]`.
  - `Transcript.approvals: [Approval]`, in arrival order, one source: set from
    the snapshot after its history replays (as `queued` is), appended by
    `.approval` unless the ID is present, removed by `.approvalEnded`. The
    transcript is the only holder of pending approvals.
  - `ApprovalResponse { case allow(updatedInput: JSONValue), deny(message: String) }`
    encodes to the protocol's `response`; `Request.sessionApprove(session,
    requestID: String, ApprovalResponse)`, reply kind `.done`.
  - `ToolInput.swift` (`OxKit`): `Approval.subject` (reuses `Wire.swift`'s
    subject rule, `"Input"` when empty), `Approval.label` (the existing tool
    label rule), `Approval.inputJSON` (pretty, sorted keys), and
    `Approval.questions: [Question]?` (`nil` unless the tool is AskUserQuestion
    with the recorded shape, so a malformed one falls back to the card, as
    `questionsOf` does). `Question { text, header?, options: [Option{label,
    description?, preview?}], multiSelect }`.
  - Drafts, as pure values with the web's rules: `CardDraft { choice:
    Choice? (allow, deny, other), reply }` with `ready` and `response(input)`;
    `FormDraft { page, answers: [QuestionAnswer{labels, other, text}] }` with
    `answer(of:)`, `currentAnswered`, `allAnswered`, `response(input,
    questions)`, and `pick` / `setOther` / `setText` that keep a single-select
    answer to one of an option or Other. `ApprovalDraft` is `.card(CardDraft)` or
    `.form(FormDraft)`, so an approval's draft is one or the other by type.
  - `Chat` gains `drafts: [String: ApprovalDraft]` and `answering: [String:
    RequestID]` (approval ID to its request). Both are keyed by approval ID, and
    an approval ID names one session, so no entry crosses sessions.
  - `Store.waiting(_ id)`: the live transcript's approvals minus `answering`.
    `Store.answer(_ session, _ approval, _ response)` sends when the link is up,
    the approval is in `waiting`, and nothing else is in flight for it. The view
    offers Submit only then.
- **Ownership.** New state: `Chat.drafts`, `Chat.answering`, `Store.frontmost`,
  and the notifier's authorization. Owned by `Store` (chats) and the app
  (notifier).
  - `drafts` exist so unsent answers survive switching sessions and a refusal.
    Created on a view's first read (`Store.draft(session, approval)`), removed
    on `.approvalEnded` for any session (applied in `applyToChat` like
    `prompt`), on a `session/get` reply that no longer holds the approval, on
    `session/destroyed`. A draft for an approval whose end arrived while its
    session was not loaded is removed by that same update; one that outlives a
    reconnect is removed by reconciliation.
  - `answering` exists for Actions show at once. A failure reply or `.closed`
    removes the entry, and the approval returns with its draft. A success reply
    leaves it, and `.approvalEnded` removes it, so the approval stays hidden
    whether `approval_answered` comes before or after the reply. A `session/get`
    reply drops entries for approvals it no longer holds.
- **Notification.** Settled here:
  - Trigger: an `approval` update (live, not a `session/get` snapshot or a
    reconnect replay) for a session in the listing, not archived, unless the
    session is selected and the app is frontmost (`Store.frontmost`, set by the
    app from `NSApplication` activation notifications). Nothing posts for
    approvals already pending at launch or after a reconnect; the sidebar
    already shows those sessions as waiting. Nothing posts in Auto, since oxd
    publishes no approval there.
  - One decision point: `Store` decides and calls `Notifier.post(Notice)` where
    `Notice { sessionID, approvalID, title: session label, body: "Allow <label>?
    <subject>" }`; `Notifier.withdraw(approvalID)` runs on `.approvalEnded`.
    `Notifier` is an `OxKit` protocol so tests record calls; the app's
    implementation is `Ox/Notifier.swift`.
  - Click: the notification center delegate selects `sessionID` through the
    store and activates the app and window. The notification's identifier is
    the approval ID, so a withdrawn approval removes its delivered
    notification.
  - Authorization: `requestAuthorization([.alert, .sound])` once at launch.
    Granted: post banners. Denied or failed: log the reason to stderr and post
    nothing; the app works otherwise. The Dock icon also bounces
    (`NSApp.requestUserAttention(.informationalRequest)`) on each notice while
    not frontmost, which needs no authorization.
  - `UNUserNotificationCenter.current()` raises an exception outside an app
    bundle and the notifier is not built under `--snapshot`. `Notifier` returns
    a no-op when `Bundle.main.bundleIdentifier` is nil or `--snapshot` is set.
  - Foreground presentation: the delegate's `willPresent` returns `.banner` and
    `.sound`, since `Store` already withheld the one the user is looking at.
- **Authorization check.** `UNUserNotificationCenter` works for the ad-hoc
  signed bundle `build.sh` makes when it runs from a folder under the home
  directory, such as `macos/build/` (verified by the user: `requestAuthorization`
  returned granted, status authorized). It fails for a bundle in `/tmp`. The
  implementer's live check runs the real `make mac` build from `macos/build/`,
  never from `/tmp`.
- **Trust boundaries.** Same socket and user. Live checks run against
  `make dev`'s `oxd` with `--socket .state/oxd.sock`; answering an approval acts
  on a real session, so the user's `~/.local/state/ox/oxd.sock` is never dialed
  with this build.

### Views

- `ApprovalsView(store:, session:, approvals:)` inside `TranscriptView`'s
  `LazyVStack`, after the queued prompts and before the working indicator, one
  `ApprovalView` per waiting approval in arrival order. The existing
  at-bottom follow keeps a new approval in view. The working indicator hides
  while approvals show (the state is `requires_action`).
- `PermissionCardView`: a `GroupBox` titled "Allow <label>?". A
  `DisclosureGroup` whose label is the subject (one line, monospaced) and whose
  body is the input JSON (`Text`, selectable, scrollable). A `Picker` with
  `.pickerStyle(.radioGroup)` over Allow, Deny, Other; beneath, a `TextField`
  "Other" that selects Other when typed in and, on Return, submits. A
  `.borderedProminent` Submit with `.keyboardShortcut(.defaultAction)`, disabled
  until `ready`.
- `QuestionFormView`: a `GroupBox` titled "Claude asks"; the shown question
  (header as a caption, question text); each option a row with a
  `Toggle(.checkbox)` (multi) or a plain `Button` showing the SF Symbols
  `circle` / `largecircle.fill.circle` (single), the label, the description as
  secondary text, and the Markdown preview in a `MarkdownView` box; then an Other
  row (checkbox or radio indicator plus `TextField`). A row of "n of N", Decline
  (`.bordered`), Previous (when more than one question), and Next or Submit
  (`.borderedProminent`), enabled by `currentAnswered` / `allAnswered`.
- The chat's error already shows under the composer; a refused answer's message
  appears there.

## Check your assumptions

None. The user settled these: notify only for approvals that arrive while the
app runs, the Dock bounce accompanies the notification, and the notification
changes no requirement.

## Test plan

OxKit tests (`make mac-test`), at the layer that observes each behavior:

- `WireTests`: `approval`, `approval_answered`, `approval_cancelled` decode;
  `session/get` `approvals` decode (new fixture `approvals.jsonl`, recorded
  from `make dev`'s `oxd` by sending `approve Bash {...}` and an
  AskUserQuestion to the fake harness); `Request.sessionApprove` encodes the
  exact params for allow (with `updatedInput`, including a large integer kept
  exact) and deny; `JSONValue` round-trips nested input.
- `TranscriptTests`: approvals append, de-duplicate by ID, end on answered and
  cancelled, and a snapshot's list wins over replayed history.
- New `ToolInputTests`: subject, label, empty-input subject, JSON, questions
  parse, a malformed AskUserQuestion has no questions.
- New `ApprovalDraftTests`: card readiness and responses (Deny, Other with
  message, blank Other not ready); form single/multi-select, Other exclusivity,
  `currentAnswered` gates Next, answers by question text, Decline, one-question
  form.
- `StoreTests` with `Peer`: a pending approval appears from `session/get` and
  from an update; Submit sends `session/approve` with the exact request; the
  approval leaves `waiting` while in flight; a failure reply restores it with
  its draft and shows the error; a draft survives `select` away and back;
  `approval_answered` from elsewhere removes it and its draft; `.closed` clears
  `answering`; two approvals answered independently; a second answer is not
  offered while one is in flight; a reply arriving before and after the
  `approval_answered` update leaves the same state.
- `StoreTests` notification cases with a recording `Notifier`: posts for an
  approval update on an unselected session, and on the selected session while
  not frontmost; does not post when selected and frontmost, for `session/get`
  approvals, for an archived session, or twice for one approval ID; withdraws on
  answered and cancelled.
- Live, against `make dev`'s `oxd` with `--socket .state/oxd.sock`: `Ox
  --snapshot` of a session with a permission card (`approve Bash {"command":"echo hi"}`)
  and one with a two-question form; answer each in the running app and confirm
  the fake harness continues (Allow, Deny with a message, the form's answers);
  answer one from the web UI and see it leave the app. The app runs from `macos/build/`. The
  click-to-select behavior is checked by hand in the user's session.
- Skipped: `make test`, `make e2e`, `make live`; no Go or web code changes.

## Implementation plan

1. `OxKit/JSONValue.swift` (new) and `Wire.swift`: `JSONValue`; `Request` params
   to `JSONValue`; `sessionApprove`; `ApprovalResponse`; `Approval` and the
   `.approval` / `.approvalEnded` updates; `Snapshot.approvals`. Tests.
2. `OxKit/Transcript.swift`: `approvals`. Tests.
3. `OxKit/ToolInput.swift` (new) and `ApprovalDraft.swift` (new): subject,
   label, JSON, questions, the drafts. Tests.
4. `OxKit/Chat.swift`, `Store.swift`: `drafts`, `answering`, `waiting`,
   `answer`, `draft` access, reply and `.closed` handling, `applyToChat` for
   approval ends, reconciliation on `session/get`; `Notifier` protocol,
   `frontmost`, notification decisions. Tests.
5. `Ox/ApprovalsView.swift` (new), `Ox/TranscriptView.swift`: the card, the
   form, placement, working indicator rule.
6. `Ox/Notifier.swift` (new), `Ox/OxApp.swift`: authorization at launch,
   delegate (click selects and activates), foreground presentation, dock
   bounce, `frontmost` from `NSApplication` notifications, no-op without a
   bundle or under `--snapshot`.
7. Documents: `docs/architecture.md` "macOS app" (approvals in the transcript,
   `Chat.drafts` and `answering`, the notifier and its AppKit/UserNotifications
   files, Foundation-only claim), `README.md` Ox.app description.
8. Live checks above.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md` ("macOS app", "Chat"): approvals as transcript state,
  the per-session drafts and answers in flight, the notifier, which files may
  import AppKit and UserNotifications.
- `README.md`: Ox.app's description gains answering approvals and notifications.
  The notification's trigger and click are described in `docs/architecture.md`.
