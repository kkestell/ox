# Attach images in Ox.app and show the transcript's images

## Goal

Ox.app cannot attach images to a prompt and shows no images in the transcript,
though `oxd` and the protocol carry them end to end: `session/send` takes
`images`, `prompt_queued`, `prompt`, `prompt_cancelled`, and `tool_result` carry
image IDs, and `session/image` serves each one. The deleted web UI did all of
this. When the change is done, the user attaches PNG, JPEG, GIF, and WebP images
to a prompt, in a session's composer and in the new-session sheet, by picking
files, pasting, or dropping them; sees and removes them before sending; sees
them under their prompt in the transcript; sees the images a tool call returned
under the call; and clicks any of them to see it whole. The change is Ox.app
only.

## Related code

- `macos/Sources/OxKit/Wire.swift` — `Request.sessionSend` sends only text;
  `Input` and `Update.toolResult` drop `images`; no `session/image` request or
  reply kind.
- `macos/Sources/OxKit/Chat.swift` — `Chat.draft`, `Outgoing`, `take`,
  `restore`, `sendable`: the composer's text and the prompt on the way. Images
  join each.
- `macos/Sources/OxKit/NewSession.swift` — `NewSessionForm.text` and `blank`.
- `macos/Sources/OxKit/Store.swift` — `send`, `applyCreationReply`, `recover`,
  `failRequests`, `start` (re-sends what a lost connection left pending, as
  for `workspace/get`), `applyReply`, `select`.
- `macos/Sources/OxKit/Transcript.swift` — `appendInput` builds a prompt's rows;
  `Tool` and `setTools` settle a tool call.
- `macos/Sources/Ox/ComposerView.swift`, `NewSessionView.swift` — both use a
  SwiftUI `TextEditor`. Its `NSTextView` reads strings, RTF, URLs, and file
  names from the pasteboard, never image data, so a pasted screenshot cannot
  reach `onPasteCommand`. A file dropped or pasted on it is inserted as its
  path or name.
- `macos/Sources/Ox/TranscriptView.swift` — `RowView`, `ToolView`, `Latest`,
  `QueuedView`, and the pending prompt.
- `internal/server/methods.go` (`decodeImages`, `imageSession`) and
  `internal/agent/agent.go` (`ImageType`) — oxd's rules this change mirrors:
  type from the bytes, 10 MiB decoded per prompt.

## Decisions

- **Attachments are checked once, at the boundary.** `Attachment` in OxKit is
  the only holder of image bytes to send. Its one initializer takes `Data` and
  fails unless the bytes begin with a PNG, JPEG, GIF, or WebP signature, the
  four types oxd's `http.DetectContentType` accepts. Each has an `id` from
  `newID()`, and `==` compares `id` alone, so comparing chats never compares
  megabytes. One function, `attach(_ data: [Data], to images: [Attachment]) ->
  Result<[Attachment], String>`, adds data to a list or refuses all of it, as
  the web UI did: any data that is not one of the four types refuses with
  `attach PNG, JPEG, GIF, or WebP images`, and a total over 10,485,760 bytes
  with `images are larger than 10 MiB`. The composer and the new-session sheet
  both call it.
- **Images travel with the text.** `Chat.images` sits beside `draft`;
  `Outgoing` gains `images`. `take` moves both, and `restore` puts the
  outgoing images ahead of those attached since, as it does the text. A
  refused send, a `prompt_cancelled`, Stop, a lost connection, and a reconnect
  that finds the prompt dropped all go through `restore`, so no path returns
  text without its images. `sendable` is nonblank text or at least one image.
  A restore can leave more than 10 MiB attached; oxd then refuses the send
  with its error and the images return again, which is the simplest handling
  of a rare case.
- **The new-session sheet takes images.** "Attaching images" covers any
  prompt, and the sheet's text is the session's first prompt.
  `NewSessionForm.images` holds them; `blank` becomes blank text and no images.
  The successful creation moves text and images into the new chat before
  `take`; `recover` gives the chat both.
- **One editor reads images.** A new `PromptEditor`, an `NSViewRepresentable`
  over an `NSTextView` subclass in a scroll view, replaces `TextEditor` in the
  composer and the sheet. Its `readablePasteboardTypes` adds PNG, JPEG, GIF,
  WebP, and TIFF so Paste is enabled for an image. `paste(_:)` and
  `performDragOperation(_:)` first take images from the pasteboard: file URLs
  are read as files; otherwise each item's PNG, JPEG, GIF, or WebP data is
  taken as is, and TIFF data, which macOS puts on the pasteboard for copied
  bitmaps, is converted to PNG. A pasteboard with neither falls to `super`, so
  text and web links paste and drop as before. Return sends through the
  delegate's `textView(_:doCommandBy:)` for `insertNewline(_:)` unless Shift is
  held or the view has marked text, which replaces `onKeyPress` and
  `inputMethodComposing()`. The editor keeps the composer's one-to-eight-line
  growth (the hidden `Text` sizing it stays), plain text, undo, and focus on
  appearing. The file reading and TIFF conversion live in one helper,
  `imageData(from: NSPasteboard)` and `imageData(from: [URL])`, used by the
  editor, the drop on the session, and the attach button; an unreadable file
  refuses the whole attach with `could not read <name>`.
- **Picking files** uses an `NSOpenPanel` limited to the four types with
  multiple selection, opened from a paperclip button left of the settings
  menus and beside the sheet's prompt. A second `.fileImporter` would sit in
  the same hierarchy as `ContentView`'s Add Workspace importer.
- **Dropping on the session**: `DetailView` takes `.dropDestination(for:
  URL.self)` while the composer shows for an unarchived session, and the sheet
  takes the same over its form. Non-file URLs refuse as non-images.
- **Stored images load on demand, for the selected session only.**
  `Store.images: [String: ImageLoad]`, keyed by image ID (unique across
  sessions), where `ImageLoad` is `.loading(RequestID?)`, `.loaded(Data)`, or
  `.failed(String)`. A stored image's view calls `store.loadImage(id)` when it
  appears; the store sends `session/image` for the selected session unless the
  entry exists, or records `.loading(nil)` while the link is down. The lazy
  stack creates only visible rows, so only visible images load. `select`
  clears `images` and `shownImage` whenever the selection changes, which bounds
  memory to one session. A reply settles the entry holding its request ID; a
  reply whose entry was cleared matches none and is ignored. `failRequests`
  turns each `.loading(_)` into `.loading(nil)`, and `start` re-sends each,
  as it does `workspace/get`. A refusal shows its error in place of the image.
- **Clicking a stored image** sets `Store.shownImage`, and `DetailView`
  presents a sheet with the image scaled down to fit, never up, with Done
  (Escape). The image's bytes are already in `images`. An in-app sheet keeps
  the bytes in memory and writes no file.
- **Views reach images through the environment.** `DetailView` puts the store
  in the environment; `StoredImageView` reads it, and hands loaded bytes to a
  child equatable by image ID, so loading one image does not redraw the
  others. This keeps `RowView`'s equatable inputs unchanged.
- **Transcript rows.** `Input.images: [String]` (default `[]`). `appendInput`
  adds an `.inputImages([String], first: Bool)` row after a prompt's text rows,
  drawn in the prompt's background; a prompt of images with blank text gets no
  text row, and its images row is first. `Update.toolResult` gains `images`,
  and `Tool.images` is set with its outcome. `ToolView` shows the images under
  the call's line; `Latest`, the running group's one-line form, does not.
  `QueuedView` shows a queued prompt's stored images, and the pending prompt's
  attachments from its `Outgoing`.
- **Requirements:** "Attaching images", "Attached images in the composer",
  "Composer after a send", "Blank prompts", and "Stop" hold through `Chat` as
  above: the images live in the store for the app's life, so switching views,
  reconnecting, and archiving keep them as they keep the text. "Prompts as
  sent", "Tool calls", and "Images in the transcript" hold from the history
  and the live stream alike, since both build rows through
  `Transcript.apply`; "One transcript" holds because image IDs come from the
  recorded updates. "Every request settles": each `session/image` ends in its
  bytes or an error shown in place, and a lost connection re-sends it on the
  next. A second client's prompt with images shows its stored images once
  queued or taken. "Failed creation" and "Lost creation reply" keep the
  sheet's images with its text. "Enter to send" holds through the new
  editor's Return rule.
- **Construction:** only `Attachment.init?(data:)` makes an attachment, so
  every attached image is one of the four types; `attach` is the one place
  that applies the type and size rule; `Outgoing` carries its images, so text
  and images return together; an image load carries its request, so a reply
  for a cleared load finds nothing.
- **Ownership:** `Chat.images`, `Outgoing.images`, and `NewSessionForm.images`
  are owned by the store with the text beside them; their user-visible need is
  "Attached images in the composer"; they end as the chat and sheet do.
  `Store.images` is needed for "Prompts as sent", "Tool calls", and "Images in
  the transcript"; its race is a reply after the selection changed, which
  finds no entry; its cleanup is the selection change. `Store.shownImage` is
  needed for "Images in the transcript" and ends with the sheet or the
  selection change.
- **Trust boundaries:** Ox.app reads only files the user picks, pastes, or
  drops, and writes none.

## Check your assumptions

1. **Images survive a failed new session.**
   - **Plan:** The new-session sheet takes images like the composer. If
     creating the session fails, the images stay in the sheet with the text
     and settings. Changes "Failed creation" from "If creating a session
     fails, its text and settings stay where the user wrote them, with the
     error, and the user can submit again." to "If creating a session fails,
     its text, images, and settings stay where the user wrote them, with the
     error, and the user can submit again."
   - **Alternative:** Keep images out of the sheet, so a session's first
     prompt is text only and the user attaches images from the second prompt
     on; the requirement stays as it is.
2. **Where a tool call's images show.**
   - **Plan:** Images a tool returns, such as a screenshot Claude read, show
     under that tool call inside the turn's "Worked for" group, so they are
     seen when the group is expanded, as every tool call is.
   - **Alternative:** Also show them in the collapsed group beneath the final
     reply, so they are seen without expanding; it adds a second place images
     appear and makes long turns taller.

## Test plan

All Ox.app, through `make mac-test`.

- `WireTests.requestsEncodeToTheirProtocolLines`: `session/send` with images
  sends them as base64 strings and omits `images` without any;
  `session/image` encodes `session_id` and `image_id`.
- `WireTests.streamLinesDecode`: `prompt_queued` and `prompt` with `images`
  decode their IDs; `tool_result` with `images` decodes them.
- `WireTests.createdAndRepositoryRepliesDecode`: an image reply decodes its
  base64 `data`. `errorsFailEveryKind` includes `.image`.
- `ChatTests`: `takeMovesTheDraftToOutgoing` and
  `restorePutsTheTextAheadOfWhatWasTypedSince` cover images;
  `textIsSendable` gains images with blank text; a new case for `attach`
  accepts each of the four signatures, refuses everything when one item is
  not an image, and refuses a total over 10 MiB. No existing test reaches the
  new function.
- `TranscriptTests.messagesAndReportsHaveHeaders`: a prompt with images ends
  in an images row; a prompt of images with blank text has only the images
  row, marked first. `toolResultSettlesItsTool`: the result's images reach the
  tool. `historyAndStreamBuildTheSameRows` covers a prompt with images.
- `StoreTests.sendClearsTheDraftAndTheUpdateSettlesIt`: the send carries the
  images and clears them; `refusedSendReturnsTheTextWithTheError`,
  `cancelledPromptReturnsOnceWhicheverComesFirst`, and
  `lostConnectionFailsASendAndReturnsItsText` return the images ahead of those
  attached since; `draftSurvivesSwitchingAndReconnecting` keeps them;
  `nothingSendsWhileTheQueueHoldsInputOrTheSessionIsArchived` checks an
  images-only draft is sendable.
- `StoreTests.creationSendsThePromptAndOpensTheSession`,
  `aRefusedFirstSendReturnsTheTextToTheSession`, and
  `anExistingSessionOpensWithThePromptUnsent`: the sheet's images go in the
  first send, return to the session, and open unsent.
- New `StoreTests.imagesLoadForTheSelectedSession`: a load sends one
  `session/image`, a second load of the same ID sends none, the reply settles
  it, a refusal shows its error, a reply after the selection changed is
  ignored, and a load pending at a lost connection is sent again on the next.
  No existing test reaches the image loads.
- By hand through `make dev`: paste a screenshot, paste and drop image files,
  pick files, refuse a text file and an oversized set, remove an image, send;
  the fake harness's `read image` prompt shows the tool's image; click an image
  to open it.

## Implementation plan

1. `macos/Sources/OxKit/Attachment.swift` (new): `Attachment`, the signature
   check, `attach`.
2. `Wire.swift`: `Request.sessionSend(_, messageID:, text:, images: [Data])`;
   `Request.sessionImage(_, imageID:)` with `ReplyKind.image` and
   `Reply.image(Data)`; `Input.images`; `Update.toolResult(id:isError:images:)`.
3. `Chat.swift`: `images`, `Outgoing.images`, `take`, `restore`, `sendable`.
4. `NewSession.swift`: `NewSessionForm.images`, `blank`.
5. `Transcript.swift`: `Row.Kind.inputImages`, `Tool.images`, `appendInput`,
   the `toolResult` case.
6. `Store.swift`: `attach`, `detach`, `attachToNewSession`,
   `detachFromNewSession`; images in `send`, `applyCreationReply`, and
   `recover`; `images`, `ImageLoad`, `loadImage`, `shownImage`, `showImage`,
   `dismissImage`; `select`, `failRequests`, `start`, `applyReply`.
7. `macos/Sources/Ox/PromptEditor.swift` (new): the editor and the pasteboard
   and file helpers.
8. `macos/Sources/Ox/ImageViews.swift` (new): attachment thumbnails with
   remove, the attach button, `StoredImageView`, and the image sheet.
9. `ComposerView.swift` and `NewSessionView.swift`: `PromptEditor`,
   thumbnails, the attach button; delete `inputMethodComposing()`.
10. `TranscriptView.swift`: the environment, the drop, the image sheet, the
    images row, `ToolView`'s images, `QueuedView`'s images.
11. The tests above, then the docs below.

## Requirement changes

- **Changed:** **Failed creation.** Old: "If creating a session fails, its text
  and settings stay where the user wrote them, with the error, and the user can
  submit again." New: "If creating a session fails, its text, images, and
  settings stay where the user wrote them, with the error, and the user can
  submit again."

## Documentation updates

- `docs/architecture.md` ("macOS app"): AppKit's files become `OxApp.swift`,
  `Snapshot.swift`, `Notifier.swift`, `PromptEditor.swift`, and
  `ImageViews.swift`; `Store` owns the selected session's image loads and the
  image shown; Reconnect re-sends `session/image` for loads in flight; Chat's
  draft holds its attached images, and the outgoing prompt returns its text and
  images; `canCreate` needs text or images.
- `AGENTS.md` (Source Map): add `Attachment.swift`, `PromptEditor.swift`, and
  `ImageViews.swift`. This lands on `main` as workflow work.
