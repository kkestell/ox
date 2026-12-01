# Pin approval buttons in Ox.app and drop the transcript's trailing spinner

## Goal

In Ox.app, an approval's buttons (Deny and Allow, or Decline, Back, and
Next/Submit) scroll with its content, so a tall question hides them below the
card's edge. Each approval card should keep its buttons visible beneath its
scrolling content, as a Mac sheet does. The transcript's trailing working
spinner goes; the turn's "Working for 10s" heading, the sidebar's spinner, and
the composer's Stop button show the session is busy.

## Related code

- `macos/Sources/Ox/ApprovalsView.swift` — `PendingView` stacks every waiting
  approval, buttons included, in one `ScrollView` capped at 360pt.
  `PermissionCardView` and `QuestionFormView` each end in their button row.
- `macos/Sources/Ox/ComposerView.swift:28` — shows `PendingView` above the
  composer box when `store.waiting` is non-empty.
- `macos/Sources/OxKit/Store.swift:381` — `front(_:)`, the first waiting
  approval, which the Allow and Deny menu commands already act on
  (`macos/Sources/Ox/Commands.swift:40`).
- `macos/Sources/Ox/TranscriptView.swift:106,149` — the trailing `ProgressView`
  and the `working` property behind it, the only reader of `TranscriptView`'s
  `store`, `session`, and `state`.
- `macos/Sources/OxKit/Transcript.swift:152` — `lastItem`, public only for
  `working`.

## Decisions

- **One approval at a time.** The card shows `store.front(session)`, the oldest
  waiting approval. When it is answered or withdrawn, the next takes its place.
  This is the standard Mac form (one alert or sheet at a time), keeps one set
  of buttons on screen, and makes the card the approval the Allow and Deny menu
  commands already answer. Every approval stays reachable in order. No new
  state: `front` derives from `waiting`.
- **Pinned buttons.** The card is a column: the approval's content in a
  `ScrollView` whose height follows the content up to a cap (about 300pt),
  then the button row, always visible. For a permission card the row is the
  reply field with Deny and Allow; for a question form it is the page count
  with Decline, Back, and Next/Submit. The Other field stays with the options
  in the scrolling content.
- **Card identity.** The card carries `.id(approval.id)`, so a permission
  card's expanded input and the scroll offset start fresh for the next
  approval.
- **Spinner.** `working` and its `ProgressView` go, and with them
  `TranscriptView`'s `store`, `session`, and `state`; `lastItem` becomes
  private. The running-tool spinner in `ToolView` stays.
- **Requirements:** "Permission requests" and "Working" change (below).
  "Questions from Claude", "Allow and Deny", and "Unsent text" hold: drafts
  live in `Store` keyed by approval ID, so an approval that waits behind
  another keeps its draft and page.

## Check your assumptions

1. **Several approvals show one at a time.**
   - **Plan:** When Claude asks for several approvals at once, the card shows
     the oldest, with its buttons always visible; answering it brings up the
     next. Changes "Permission requests" from "A tool permission request
     appears in its session on every page, including after a reload, until it
     is answered or withdrawn." to "A tool permission request appears in its
     session on every page, including after a reload, until it is answered or
     withdrawn. When several wait, they appear one at a time, oldest first."
     The web client still stacks them, so it falls outside this text until it
     is retired.
   - **Alternative:** Keep every approval in the card and add arrows to move
     between them, each with its own pinned buttons. The user can answer out
     of order, at the cost of an extra control and a selection the app must
     track and reset when approvals end.
2. **The transcript no longer shows a busy sign before a turn's first tool
   call.**
   - **Plan:** The "Working for 10s" heading appears only once a turn calls a
     tool or reasons. Between sending a prompt and that point, and in a turn
     that only replies, the sidebar's spinner and the Stop button show the
     session is busy, and the transcript shows nothing extra. Changes
     "Working" from "While the agent works with no reply or reasoning streaming
     in and no tool call running, the transcript shows that the agent is
     working, until its next output appears." to "While the agent works, its
     session shows that it is working, until the turn ends."
   - **Alternative:** Keep the transcript's busy sign for that gap by showing
     the "Working for 10s" heading from the moment the turn starts. The
     transcript always says it is working, at the cost of reworking how a
     turn's work is grouped.

## Test plan

- The card's approval is the first waiting one, and the next follows once it
  is answered: `frontIsTheFirstWaitingApproval` in
  `macos/Tests/OxKitTests/StoreTests.swift` already covers it; no new OxKit
  logic.
- Pinned buttons and the removed spinner are layout only. Check by hand with
  `make mac` and `make dev`: a question with long option previews keeps its
  buttons visible while its options scroll; a permission card with a long
  command, expanded, keeps Deny and Allow visible; two approvals at once show
  one card, then the second after answering; a running turn shows no trailing
  spinner and tool rows still spin.

## Implementation plan

1. `ApprovalsView.swift`: give `PendingView` the single approval
   (`store.front(session)`), and add a private card container that measures
   its content, scrolls it up to the cap, and pins a footer beneath it, with
   the existing background, stroke, and padding. `PermissionCardView` and
   `QuestionFormView` pass their content and their button row to it. Key the
   card with `.id(approval.id)`. Update the comments to match.
2. `ComposerView.swift`: show `PendingView` when `store.front(session.id)` is
   non-nil, passing that approval.
3. `TranscriptView.swift`: remove `working`, its `ProgressView`, and the
   `store`, `session`, and `state` properties, and their arguments in
   `DetailView`.
4. `Transcript.swift`: make `lastItem` private.
5. `docs/functional-requirements.md`: apply the approved text for "Permission
   requests" and "Working".

## Requirement changes

- **Changed:** **Permission requests.** Old: "A tool permission request appears
  in its session on every page, including after a reload, until it is answered
  or withdrawn." New: "A tool permission request appears in its session on
  every page, including after a reload, until it is answered or withdrawn.
  When several wait, they appear one at a time, oldest first."
- **Changed:** **Working.** Old: "While the agent works with no reply or
  reasoning streaming in and no tool call running, the transcript shows that
  the agent is working, until its next output appears." New: "While the agent
  works, its session shows that it is working, until the turn ends."
