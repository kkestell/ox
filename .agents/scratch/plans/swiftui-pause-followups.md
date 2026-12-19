# Plan: pause, follow-ups, steering and Stop and send in the SwiftUI apps

Bring `apple/` (macOS and iOS) to the web client's composer behavior: paused
state and Resume, the editable follow-up queue, steering with queued and taken
acknowledgements, Stop and send, and `prompt_cancelled` errors. `oxd` owns all
of this state. The app sends what the user changed and shows what `oxd`
broadcasts. Tests, docs and Makefile work are out of scope.

Paths: server code is under `internal/`, the web client under
`cmd/ox/web/src/`, and Swift code under `apple/Sources/`.

## Corrections to the brief

- `prompt_cancelled` has no `interrupted` field on the wire.
  `Update.Interrupted` is `json:"-"` (`agent/agent.go:338-341`). Only `error`
  is sent (`agent.go:326`, set in `server/inputs.go:111-119`). The web type
  agrees (`protocol.ts:99`).
- `paused` isn't in the `session/get` payload. It's only in `sessionInfo`, the
  form `workspace/list` and `session/created` use (`server/methods.go:486-510`).
  `getSession` returns snapshot, settings, pending, history, `follow_ups` and
  processes (`methods.go:694-701`).
- The old app drops a cancel's error at `OxKit/Wire.swift:1218-1219`, not
  1114-1115.
- `queue_follow_up` and `stop_and_send` refuse a paused session.
  `workingSession` requires `!sess.paused` (`server/followups.go:26-32`). Only
  `send` works while paused, and it unpauses the session.

## Protocol (verified)

The app must send these requests:

| Method | Params | Result | Server |
| --- | --- | --- | --- |
| `session/send` | `session_id`, `text`, `images?` (base64) | `{message_id}` | `methods.go:121,727-730,793-816`; `session.go:115-124`: busy while a replacement is pending, unpauses on success |
| `session/queue_follow_up` | same as send | `{message_id}` | `methods.go:123`; `inputs.go:229-240`; needs a working, unpaused session |
| `session/stop_and_send` | same as send | `{message_id}` | `methods.go:125`; `inputs.go:58-83`; same precondition |
| `session/edit_follow_up` | `session_id`, `message_id`, `text?`, `remove_image_ids?`, `images?` (base64, appended) | `{}` | `followups.go:34-69,71-92`; `inputs.go:295-307` |
| `session/remove_follow_up` | `session_id`, `message_id` | `{}` | `followups.go:40-69`; `inputs.go:285-293` |
| `session/resume` | `session_id` | `{}` | `methods.go:152-155`; `inputs.go:136-142`: busy (`-32002`) while a replacement is pending |
| `session/interrupt` | `session_id` | `{}` | `methods.go:876-880`; `session.go:190-235` |

The web types match: `protocol.ts:139-143,151,153`. A missing follow-up
returns `-32001` with the message `follow-up is no longer queued`
(`inputs.go:276`).

The app must handle these notifications and fields:

- `session/paused` and `session/resumed`, each `{session_id}` (`session.go:294-316`;
  `protocol.ts:176-177`). Pausing happens only on a user Stop that has
  something to stop (`session.go:198-207`). Sending or resuming unpauses.
- `paused?: bool` in `workspace/list` and `session/created` session entries
  (`methods.go:496`; `protocol.ts:40`).
- `session/follow_ups`, `{session_id, follow_ups: [{message_id, text, images?}], error?}`.
  It carries the whole ordered list each time, empty on clear
  (`followups.go:12-24`; `protocol.ts:64,182`). `error` is set when a handoff
  failed and the rest of the list was discarded (`inputs.go:250-261`).
- `session/get.follow_ups`, present only when nonempty (`methods.go:699`;
  `docs/dev/protocol.md:530`).
- `session/update` `prompt_cancelled` with optional `error` (`agent.go:286,326`).
  Stop drops held input and follow-ups (`inputs.go:154-160`), with no error.
  A replacement that fails to hand off, or a process exit, carries `error`
  (`inputs.go:76,91,164`).
- `prompt_queued` then `prompt`, matched by `message_id`. This is the queued
  and taken acknowledgement (`agent.go:284-286`; `protocol.md:493-494,1044`).
  The Stop and send replacement appears in `prompt_queued` and
  `session/get.queued`, not in `follow_ups` (`inputs.go:25-30,70`;
  `lifecycle.go:294`; `protocol.md:506-507`).
- `session/image` also serves follow-up images (`methods.go:833-836`), so the
  existing `StoredImagesView` loads them.

While paused, `oxd` holds back owed notices (`inputs.go:183`) and reports
(`report.go:138`), and refuses `send_message` (`mcp.go:852`). The app needs no
logic for this.

## Web behavior to copy (reference)

- **Eligibility** (`composer.ts:32-48`): nothing works on an archived session
  or while a request is pending.
  - `interrupt` needs a working state.
  - `send` needs a ready draft.
  - `queue` and `stop_and_send` also need `working && !paused`.
  - The session can be steered when it's working and not paused.
- **Controls** (`Composer.tsx:156-316`):
  - Placeholder: "Steer this turn" while it can be steered.
  - While working, a **Stop** button (`Square`).
  - When typed: **Steer** (`CornerDownRight`) while it can be steered,
    otherwise **Send** (`ArrowUp`).
  - Desktop only, while steering: a **Send menu** chevron button.
  - Right-click or long press on Steer opens the same menu. Its items are
    "Steer now", "Queue for after this turn" and "Stop and send". The menu is
    enabled only when steering, queue is eligible, no follow-up is being
    edited, and no approval waits.
- **Keys** (`composer.ts:50-74`; `useComposerKeys.ts`; `Composer.tsx:126-129`):
  - Desktop Enter: send or steer.
  - Cmd or Ctrl+Shift+Enter while steering: Stop and send.
  - Phone: no Enter submit.
  - Escape, in order: close the command menu, cancel the follow-up edit, Stop.
  - Up in an empty draft, with the menu closed, opens the last follow-up for
    editing.
- **Follow-up list** (`FollowUps.tsx`):
  - A section labeled "Queued for later" above the input. Each row is numbered
    and shows its text and image count ("1 image" or "N images").
  - On desktop, an **Edit queued message N** button (`Pencil`). On the phone,
    the whole row is the button, labeled "Edit queued message N: text, N
    images".
  - A **Remove queued message N** button (`X`).
  - More than 3 rows collapse behind a "N queued messages" toggle, unless one
    is being edited.
  - The row being edited is hidden. The section is hidden when it's the only
    row.
- **Editing** (`useFollowUps.ts`; `Composer.tsx:197-249`):
  - The composer's editor becomes the follow-up's editor: label and
    placeholder "Edit queued message". The cluster is **Cancel** plus **Save**
    (`Check`). Enter saves on desktop, Escape cancels.
  - The patch carries only changes (`composer.ts:91-105`). Save is disabled
    when nothing changed or the result would be blank.
  - If the row disappears and this client wasn't saving it, the editor closes
    and shows "Follow-up is no longer queued; edits weren't sent"
    (`useFollowUps.ts:8,43-47,81`). The same message replaces the server's
    `follow-up is no longer queued` on a failed save.
  - Other edit or remove errors show inline above the list.
  - A `session/follow_ups` `error` opens a dialog, "Follow-up Not Delivered"
    (`store.ts:357-361`).
- **Submit** (`store.ts:292-335`; `calls.ts:372-415`):
  - The draft clears at once.
  - On a refusal or lost connection the prompt returns to the draft with the
    error. A lost Stop and send says "Connection lost. Check the transcript
    after reconnecting before sending again."
  - The view jumps to the bottom on every submit except queue
    (`SessionDetail.tsx:87`).
  - The web client does not restore a prompt that `prompt_cancelled` drops.
- **Queued input** (`transcript.ts:169-186`; `Transcript.tsx:244-260`):
  - `prompt_queued` rows show in a "Queued input" group until `prompt` moves
    them into the transcript, or `prompt_cancelled` removes them.
  - A cancel with `error` closes the open reply and appends an error row.
- **Resume** (`sidebar.ts:198-205`; `SessionMenu.tsx:13`): "Resume" appears in
  the sidebar session menu when the session is paused and not archived, before
  Archive. The web header menu omits it (`sidebar.ts:212-221`). There's no
  other paused indicator.

## OxKit model changes

### `Wire.swift`

- **`Submit`:** add `public enum Submit: String { case send = "session/send",
  queue = "session/queue_follow_up", stopAndSend = "session/stop_and_send" }`.
  Change `Request.sessionSend(String, text:, images:)` to
  `sessionSend(String, Submit, text:, images:)`, using `rawValue` as the
  method. All three reply `.sent(messageID:)`.
- **New requests:**
  - `sessionResume(String)` → `session/resume`, reply `done`.
  - `sessionEditFollowUp(String, messageID: String, FollowUpPatch)` →
    `session/edit_follow_up`, reply `done`.
  - `sessionRemoveFollowUp(String, messageID: String)` →
    `session/remove_follow_up`, reply `done`.
- **`FollowUpPatch`:** `text: String?`, `removeImageIDs: [String]`,
  `images: [Data]`. Its params hold only the fields present or nonempty:
  `text`, `remove_image_ids`, and `images` as base64.
- **`FollowUp`:** a `Decodable, Identifiable` struct with `messageID`
  (`message_id`), `text`, and `images: [String]` (decode if present, default
  `[]`).
- **`Event`:** add `sessionPaused(String, Bool)`, decoded from `session/paused`
  and `session/resumed` the way `sessionArchived` is (`Wire.swift:1024-1025`).
  Add `sessionFollowUps(String, [FollowUp], error: String?)`, decoded from
  `session/follow_ups`.
- **`Session`:** add `public var paused: Bool`, with an init default of
  `false`. In `SessionFields` (`Wire.swift:1107-1137`), decode `paused` if
  present.
- **`Snapshot`:** add `followUps: [FollowUp]`, decoding `follow_ups` if
  present, default `[]`.
- **`Update.promptCancelled`:** change it to
  `promptCancelled(messageID: String?, error: String?)`, and decode `error`
  at `Wire.swift:1218-1219`.

### `Transcript.swift` and `LiveTranscript.swift`

- **`Transcript`:**
  - Add `public var followUps: [FollowUp]`, set from the snapshot in
    `init(snapshot:)`. It's server state like `settings`, not derived from
    updates.
  - `.promptCancelled(id, error)` removes the input from `queued`. With a
    nonblank `error`, it also calls `closeReply()`, appends `.error(error)` and
    returns `tail`.
  - Delete `taken` (`Transcript.swift:266-268,293`). It only fed `Chat.reconcile`.
- **`LiveTranscript`:**
  - Publish `followUps`.
  - Add `func setFollowUps(_:)`, like `configure`.
  - Drop `taken`.

### `Chat.swift`

- **`ChatRequest`:** `.send(Outgoing)` becomes `.send(Outgoing, Submit)`.
  `Outgoing.request` takes the `Submit`.
- **Delete** `Sent`, `sent`, `taken(_:)`, `dropped(_:draft:)` and
  `reconcile(...)`. As in the web client, the draft returns only on a refused
  or lost request. A prompt that Stop drops is gone, and the queued group
  stops showing it. The old single `sent` can't track several steers anyway.
- **`outgoing`:** only the in-flight request's prompt.
- **`acting`:** leaves out a `.queue` send, so queuing doesn't jump to the
  bottom.
- **`pendingPrompt`:** returns only a `.create` prompt, for the new-session
  draft. A session's queued rows come only from `oxd`'s `prompt_queued` and
  `queued`. One source means no duplicate.
- **Follow-up work:** one enum, so a save can't exist without its editor:

  ```swift
  public struct FollowUpDraft: Equatable { id: String; text: String?; removed: [String]; added: [Attachment] }
  public enum FollowUpWork: Equatable {
      case editing(FollowUpDraft)
      case saving(FollowUpDraft)
      case removing(String, editing: FollowUpDraft?)
  }
  var followUpWork: FollowUpWork?
  var followUpError: String?
  ```

  `FollowUpDraft.patch(for row: FollowUp) -> FollowUpPatch?` follows
  `editPatch` (`composer.ts:91-105`). It returns `nil` when nothing changed or
  the result has no text and no images.

### `Store.swift`

- **Submit:**
  - `canSend(id)` becomes `canSubmit(id, Submit)`.
  - A new-session draft can only `.send`, through `canCreate`.
  - Otherwise it needs `free(id)` (`Store.swift:839-844`), a sendable draft,
    no image loads, and no open follow-up editor.
  - `.queue` and `.stopAndSend` also need `canSteer(id)`.
  - Delete the `live.queued.isEmpty` gate (`Store.swift:854`). That gate blocks
    every second steer.
  - `canSteer(id)` is `isWorking(id) && session.paused == false`.
- **`submit(id, Submit)`:**
  - Replaces `send(id)`, which stays as `submit(id, .send)` for creation.
  - `settleChat` restores the prompt with the error on failure.
  - On `.lost`, a `.stopAndSend` uses the web's lost-connection text.
  - Delete the `.sent` bookkeeping (`Store.swift:970-976`) and the
    `reconcile` call in `settleTranscript` (`Store.swift:598-602`).
- **`applyToChat`:** drop the `.prompt` and `.promptCancelled` cases
  (`Store.swift:1718-1721`).
- **Resume:** add `ListAction.resume(String)`, `canResume(id)` (connection,
  paused, not archived, `available`), and `resume(id)` through
  `act(.sessionResume(id), .resume(id))`. The existing `settleAction` failure
  path shows `failure`.
- **`applyEvent`:**
  - `.sessionPaused(id, p)` sets `listing!.sessions[id]?.paused`.
  - `.sessionFollowUps(id, rows, error)` applies only to the live transcript
    of `id`: `live.setFollowUps(rows)`, then `reconcileFollowUpWork(id, rows)`.
  - With an `error`, set `failure` to
    `"Follow-up Not Delivered: \(error)"`. `failure` is a single title string
    (`ContentView.swift:63-68`).
- **`reconcileFollowUpWork`:** the one rule, also called after
  `settleTranscript`. If the work's draft names a row no longer in `rows`:
  - `.editing` closes and sets the "no longer queued; edits weren't sent"
    error.
  - `.saving` closes with no error, since our own save consumed it.
  - `.removing(_, editing:)` drops its editor and sets the same error.
- **Follow-up API:**
  - `canEditFollowUps(id)`: `free(id)`-style checks without the chat-request
    clause, no approval waiting (`waiting(id).isEmpty`), and no follow-up work
    in flight.
  - `openFollowUp(id, row)`.
  - `editFollowUpText(id, text)`.
  - `removeFollowUpImage(id, imageID)`: a stored ID goes to `removed`, an
    added attachment is dropped.
  - `cancelFollowUpEdit(id)`.
  - `canSaveFollowUp(id)`: there's a patch.
  - `saveFollowUp(id)` → `.saving`.
  - `removeFollowUp(id, row)`: allowed while `editing` or idle.
  - Add `Pending.followUp(String)`.
  - The settle for `edit` returns to idle on `.done`. On a failure it returns
    to `.editing` with the error. The `follow-up is no longer queued` message
    maps to the lost text.
  - The settle for `remove` returns to `editing` or idle, with any error.
- **Images while editing:**
  - `beginAttachment` records its target: the draft, or the follow-up being
    edited, by message ID. A load that finishes after that editor closed is
    discarded.
  - Added images go through `attach(_:to: draft.added)`. The 10 MiB total
    with the retained images is `oxd`'s check. Its refusal shows as
    `followUpError`.
- **Selection:** selecting away from a session drops its `.editing` work, as
  unmounting does on the web.

## UI changes

### Shared (`Sources/Ox`, both platforms)

**`ComposerView.swift`**

- Replace the single action button (`ComposerView.swift:183-206`) with a
  cluster:
  - **Stop** (`stop.circle.fill`, label "Stop") while working. It's enabled by
    `canStop`.
  - **Steer** (`arrow.turn.down.right`, label "Steer") or **Send**
    (`arrow.up.circle.fill`, label "Send"), shown unless working with a blank
    draft. Steer shows when `canSteer` and the draft is sendable.
  - Steer's `.contextMenu` holds "Steer now", "Queue for after this turn" and
    "Stop and send". These are SwiftUI right-click on the Mac and long press
    on the iPhone, enabled under the web's menu rule.
  - While an approval waits, the Swift prompt stays editable
    (`ComposerView.swift:12-14`), so steering and queuing stay available. See
    open question 2.
  - In edit mode, the cluster is **Cancel** and **Save** (`checkmark`, label
    "Save").
- Placeholder: "Steer this turn" while `canSteer`. Edit mode uses "Edit queued
  message" as both the placeholder and the accessibility label.
- Above the attachments, inside the glass box, add `FollowUpsView` (new file)
  and the follow-up error (red `Label`, identifier `follow-up-error`).
- In edit mode:
  - Show the row's retained stored images with remove buttons. `StoredImagesView`
    has no remove, so add an `onRemove` to it in `ImageViews.swift`.
  - Show the added attachments with `AttachmentsView`.
  - Bind the editor to the draft's text, or to the row's text when the draft
    has none.

**`FollowUpsView.swift`** (new)

The web list as specified above, reading `live.followUps` and the store's
follow-up API:

- the section's accessibility label "Queued for later"
- the collapse toggle "N queued messages"
- per row: the number, the text on one line, and the image count
- **Edit queued message N** (`pencil`) and **Remove queued message N**
  (`xmark`)
- on iOS, the row itself is the edit button, with the web's combined label

**`PromptEditor.swift`**

- Mac: `menuKey` already sees Up and Escape (`PromptEditor.swift:83-99`).
  - In `ComposerView.menuKey`, while the skill menu is closed:
    - `.dismiss` cancels a follow-up edit, or else Stops.
    - `.up` in an empty draft, with no images, opens the last follow-up.
    - `.accept` (Return) in edit mode saves.
- iOS: rename `stop` to `escape`, which cancels a follow-up edit or else
  Stops (`PromptEditor.swift:172-231`).

**`TranscriptView.swift`**

- Wrap the `QueuedInput` rows (`TranscriptView.swift:354-361`) in one group
  with the accessibility label "Queued input".
- `pending` now comes only from a creation.

**`SidebarView.swift`**

In `SessionActions` (`SidebarView.swift:251-275`), add
`ActionButton("Resume", …, can: store.canResume, act: store.resume)` before
Archive when the session is paused and not archived. It shows in the context
menu, and on the Mac also in the Session menu, which already mirrors the
context menu, including Pin.

### Mac only (`Commands.swift`)

- "Send" (⌘⇧D) uses `canSubmit(id, .send)`.
- Add "Stop and Send" with `.keyboardShortcut(.return, modifiers: [.command, .shift])`,
  enabled by `canSubmit(id, .stopAndSend)`. A menu key equivalent reaches the
  window before `NSTextView`, which is how ⌘⇧↩ works while typing. ⌘↩ stays
  Allow.
- On desktop, add the web's **Send menu** chevron beside Steer. Use a SwiftUI
  `Menu` with label "Send menu", the same three items, and `.menuIndicator(.hidden)`.

### iPhone only

No chevron. The long press on Steer is the menu, as on the web phone layout
(`Composer.tsx:269`). Return inserts a newline.

## Steps

1. `Wire.swift`: `Submit`, the new requests, `FollowUp`, `FollowUpPatch`,
   `Session.paused`, `Snapshot.followUps`, the two events, and the cancel's
   `error`.
2. `Transcript.swift` and `LiveTranscript.swift`: follow-ups and the cancel
   error row; delete `taken`.
3. `Chat.swift`: `ChatRequest.send(_, Submit)`, `FollowUpWork`; delete the
   `Sent` machinery.
4. `Store.swift`: `canSubmit`, `canSteer`, `submit`, resume, the events,
   `reconcileFollowUpWork`, the follow-up API, attachment targets, and the
   selection drop.
5. Build both platforms. This is the model-only checkpoint, with every call
   site updated.
6. `ComposerView.swift`, the new `FollowUpsView.swift`, `PromptEditor.swift`,
   `ImageViews.swift` (`StoredImagesView` remove).
7. `TranscriptView.swift`, `SidebarView.swift`, `Commands.swift`.
8. Build both platforms, then run the Mac check below.
9. Update the punch list in `.agents/scratch/swiftui-revival.md`: Stop, pause
   and resume; Follow-ups; prompt-cancel errors; the composer parity item.

## Verification

### Builds

- Mac: `cd apple && timeout 1500 ./build.sh`
- iOS: `timeout 1800 xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator -derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build`

The OxKit test target is known not to compile (`swiftui-revival.md:28-29`).
Don't fix it here.

### Mac accessibility check against a disposable session

Drive the app as `.agents/scratch/capture-swiftui-shell.sh` and
`swiftui-shell-ax.js` do: JXA through System Events, matching elements by
`AXDescription`, `AXTitle` or `AXIdentifier`, pressing with `AXPress` and
typing with `keystroke`. Use the same Python one-liner style over
`~/.local/state/ox/oxd.sock` for setup and to read `oxd`'s state. Don't view
images.

**Setup:**

- `mktemp -d`, then `workspace/create {path}`.
- `session/create` with `harness/list`'s defaults and `permission_mode`
  `"manual"`. The prompt asks for a file write: "Create hello.txt containing
  hi."
- Wait until `workspace/list` shows `state: "requires_action"`. That state is
  working, steerable and queueable (`protocol.md:520-521`), and it holds still
  while nobody answers.
- Open `apple/build/Ox.app --args -select <id>`.

**Checks** (the expected result follows each arrow):

1. Prompt placeholder → "Steer this turn". Type `later one` → buttons "Stop"
   and "Steer" exist, and so does "Send menu".
2. Send menu → "Queue for after this turn" → "Edit queued message 1" and
   "Remove queued message 1". `session/get` shows `follow_ups[0].text == "later one"`.
3. Edit queued message 1 → change the text → "Save" → `session/get` shows the
   new text, with the same `message_id`.
4. Remove queued message 1 → `follow_ups` absent.
5. Type `steer one` → Return → a "Queued input" group holds it. Its harness
   can't take it while the approval waits. `session/get.queued` has it.
6. "Stop" → the queued group empties (`prompt_cancelled`), and
   `workspace/list` shows `paused: true`. The sidebar row's context menu shows
   "Resume". The placeholder is no longer "Steer this turn", and the queue
   items are disabled.
7. "Resume" → `paused` is absent from `workspace/list`, and Resume leaves the
   context menu.
8. Send `Create bye.txt containing bye.` and wait for `requires_action`. Type
   `replacement`, then ⌘⇧↩. `session/get.history` gains a `prompt` with
   `replacement`, and `paused` stays absent.
9. **Teardown:** `session/destroy` and `workspace/remove`, then delete the temp
   folder.

**Not covered live:** a `prompt_cancelled` with `error`, and a
`session/follow_ups` `error`. Neither can be triggered on purpose without the
fake harness. Report them as checked by build and code review only.

### iPhone

Build only. To look at it, launch it on the shared `Ox` simulator per
`AGENTS.md`, with `-pairing` and `-select` as the capture script does. That
needs the user's go-ahead, because the scratch notes used a separate
"Ox Native" simulator. Report the phone UI as unverified unless the user
checks it.

## Risks

- **No draft restore after Stop.** Deleting `Sent` changes current Swift
  behavior: a dropped prompt no longer returns to the draft. This matches the
  web client and `oxd`'s single source. Call it out in the hand-off.
- **Gap before the queued row.** With `pendingPrompt` limited to creation, a
  steer shows nothing between the request and `prompt_queued`. That takes one
  round trip, longer over TLS from the iPhone, and the web client has the same
  gap.
- **Context menu on a `Button`.** A long press can fire the tap first on some
  iOS versions. If it does, use `Menu(primaryAction:)` for Steer on iOS.
- **⌘⇧↩.** The shortcut only works through a menu item. If AppKit still hands
  it to the text view, intercept `insertNewline` with ⌘⇧ in `doCommandBy`.
- **Image budget.** Without a client-side retained-size check, an oversize
  edit is caught only by `oxd`'s refusal. The error is clear, but it appears
  after Save rather than at attach time.

## Open questions

1. **Resume in the Session menu.** Should Resume also appear in the Mac Session
   menu? The web header leaves it out. Recommended: yes, since the Mac Session
   menu already mirrors the context menu.
2. **Steering while an approval waits.** The web hides the input then
   (`Composer.tsx:183-185`), and the Swift composer doesn't. Recommended: keep
   the Swift layout and allow all three actions, since `oxd` accepts them
   (`protocol.md:520-521`). The alternative is to disable the Send menu while
   an approval waits.
3. **Adding images to a queued message.** Should this be in this change, or
   deferred? It costs the attachment-target plumbing in `Store`. Recommended:
   in, for parity.
