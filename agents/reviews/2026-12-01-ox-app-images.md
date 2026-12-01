# Review: attach images in Ox.app and show the transcript's images

## Scope and coverage

Reviewed the uncommitted changes in the `ox-app-images` worktree against base
`3270830` (`git merge-base origin/main HEAD`, also `HEAD`), checked against
`agents/plans/2026-12-01-ox-app-images.md`. The user approved the plan's two
product questions as written: the new-session sheet takes images, and a tool
call's images show under the call only. The Source Map entries for
`Attachment.swift`, `PromptEditor.swift`, and `ImageViews.swift` land on `main`
separately and are out of scope.

Verified from source: tool images render in an expanded "Worked for" group
(`WorkView` draws expanded items through `RowView`, whose `.tool` case adds
`StoredImagesView`) and not in `Latest`; every `StoredImageView` sits under
`DetailView`, which supplies the store through the environment; click-to-open
sets `shownImage` and `DetailView`'s sheet draws the loaded bytes; a selection
change removes the composer (`select` sets the transcript to `.loading` with no
previous one, so `composing` is false), so each session gets a new text view.
A probe of `imageData(from:)` on a private pasteboard confirmed that TIFF data
becomes PNG. oxd reads client lines with `bufio.Reader.ReadBytes`, and Ox.app's
reader scans from where it left off, so a 14 MB base64 line passes both ways.

Gaps:

- Pasting, dragging, the file picker, and the sheet presentation were not run;
  they need Ox.app by hand (F1).

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                  |
| -- | -------- | ------------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Medium   | Testing       | Fix      | Resolved | The plan's hand checks of the UI paths have not run  |
| F2 | Low      | Testing       | Fix      | Resolved | Removing an attached image has no test               |
| F3 | Low      | Documentation | Fix      | Resolved | Chat's error is described as only its request's error |
| F4 | Low      | Requirements  | Rejected | —      | Undo after Send brings the sent text back              |
| F5 | Low      | Requirements  | Rejected | —      | Clicking Send mid-composition can bring the text back  |

## F1. The plan's hand checks of the UI paths have not run

Medium · Testing · Fix · `macos/Sources/Ox/PromptEditor.swift:92`

`AGENTS.md` ("Verification") requires a look at Ox.app through `make dev` for a
change to what it shows, and the plan's Test plan lists the paths. The
implementer reports these unchecked: pasting a screenshot (TIFF), dropping on
the session and on the sheet, the file picker, removing an image, the
refusals, tool images in an expanded group, and click-to-open. Unit tests
reach none of them: they run in `PromptTextView`, SwiftUI drop destinations,
`NSOpenPanel`, and the image sheet.

One path needs particular attention. `imageData(from: NSPasteboard)` takes an
image whenever a pasteboard item carries one, even beside plain text. Apps
that put a picture of copied content next to its text, as spreadsheets may
when cells are copied, would then attach an image where the user meant to
paste text. Which apps do this on this macOS is unconfirmed.

### Evidence

A probe compiled from `imageData(from: NSPasteboard)` returned PNG bytes for a
pasteboard holding only TIFF, and returned an image, not `nil`, for one item
holding both a string and TIFF. Nothing else on these paths can be observed
without the running app.

### Action

Run the plan's hand checks in this worktree through `make dev`: paste a
screenshot taken to the clipboard; paste and drop image files on the composer,
the transcript, and the sheet; pick files with the paperclip in both places;
refuse a text file and a set over 10 MiB; remove an image; send; run the fake
harness's `read image` prompt and expand the group to see the tool's image;
click an image to open it, and close it with Escape. Also copy a few cells in
Numbers and paste them into the composer. If that attaches an image instead of
pasting text, it is a defect: report it in the work's final response so it is
fixed before commit.

## F2. Removing an attached image has no test

Low · Testing · Fix · `macos/Sources/OxKit/Store.swift:288`

"Attaching images" requires the user to be able to remove each image before
sending. `Store.detach` and `Store.detachFromNewSession` (line 534) implement
it, and no test calls either.

### Evidence

`grep detach macos/Tests/OxKitTests` finds nothing.

### Action

Add the assertions to existing store tests. In
`StoreTests.sendClearsTheDraftAndTheUpdateSettlesIt`, attach two images,
detach one, and expect the send to carry only the other. In
`StoreTests.creationSendsThePromptAndOpensTheSession`, attach two to the sheet,
detach one, and expect the first send to carry only the other.

## F3. Chat's error is described as only its request's error

Low · Documentation · Fix · `docs/architecture.md:495`

`Store.attach` writes a refused attach to `Chat.error` and clears it on a
successful attach. `docs/architecture.md` ("Chat") and the `Chat` comment in
`macos/Sources/OxKit/Chat.swift:34` still describe that field as the request's
error.

### Evidence

`Store.attach` sets `chats[id].error = error.message` on refusal and `nil` on
success.

### Action

Describe the field in both places as the error the composer shows: its
request's, or an attach refusal. Rewrap the `Chat` comment, whose line 34 now
runs past the others.

## F4. Undo after Send brings the sent text back

Low · Requirements · Rejected · `macos/Sources/Ox/PromptEditor.swift:51`

`updateNSView` applies outside changes to the text, such as a send clearing it
or a refusal returning it, as an undoable edit, so Undo right after Send puts
the sent text back in the composer.

### Action

Rejected: the behavior is intended and harmless. It happens only on the user's
explicit Undo; nothing is lost and nothing is sent, and "Composer after a
send" still holds, since sending clears the composer at once. Registering the
change as an edit keeps the text view's undo stack in step with its content.
The text cannot cross sessions, because a selection change removes the
composer and the next session gets a new text view.

## F5. Clicking Send mid-composition can bring the text back

Low · Requirements · Rejected · `macos/Sources/Ox/PromptEditor.swift:49`

If an input method holds marked text when the user clicks Send with the mouse,
the send takes the text and `updateNSView` skips clearing the view while text
is marked. Committing the composition then writes the whole text, sent part
included, back to the draft.

### Action

Rejected: it needs a contrived sequence. Return during a composition does not
send, and a user who is composing commits before reaching for the mouse.

## Checks run

- `make mac-test`: 157 tests in 11 suites passed.
- Pasteboard probe of `imageData(from: NSPasteboard)`, built from the change's
  code against a private named pasteboard and removed afterwards.
- The `make dev` look is F1.

## Verification 1

Checked the uncommitted working tree on base `3270830`, after the fixes for
F1, F2, and F3. `make mac-test`: 158 tests in 11 suites passed.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | The hand checks ran in `make dev` (list below). The paste risk is fixed at its cause: `pasteContent` in `Attachment.swift` takes files first, then any plain text, then images, and `imageData(from: NSPasteboard)` follows it. `ChatTests.pastesTakeFilesThenTextThenImages` covers a Finder copy, copied cells with a picture, a screenshot, and per-item image types. |
| F2 | Resolved | `StoreTests.sendClearsTheDraftAndTheUpdateSettlesIt` attaches two images, detaches one, and checks the send carries only the PNG; `creationSendsThePromptAndOpensTheSession` does the same through `detachFromNewSession`. |
| F3 | Resolved | `docs/architecture.md` ("Chat") and the `Chat` comments describe the error as its request's or why images were not attached. |

Checked by hand in `make dev`: a prompt's image under the prompt; a tool's
image (Claude reading a PNG) in the expanded group and absent when collapsed;
click-to-open showing the image unenlarged, closed with Done; pasting a TIFF
bitmap and a PNG file URL attaches; pasting a string with TIFF pastes the
text; pasting a `.txt` file and an 11 MiB PNG refuses with the right errors
and keeps existing attachments; removing an image; a send carrying text and
image that clears the composer, shows the image in the transcript, and the
agent answers from it; the file picker opens filtered to the four types.

Not checked by hand: Escape on the image sheet (the source gives Done
`.keyboardShortcut(.cancelAction)`), choosing a file in the picker, any drag
and drop, and the new-session sheet's paste and create. Pasting an image copied
in a browser is also unchecked: the new rule pastes it as text if the browser
puts plain text beside the image.

No new findings.

## Verdict

`Ready to commit`. F1, F2, and F3 are resolved. The paths listed above as not
checked by hand still need someone to try them in Ox.app.
