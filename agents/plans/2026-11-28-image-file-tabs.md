# Open images in file tabs

## Goal

An image file in the file tree opens to "file is binary", and an image in the
transcript can only be looked at at thumbnail size. A file tab shows a PNG,
JPEG, GIF, or WebP file as a picture, live as the file changes on disk.
Clicking an image in the transcript, attached to a prompt or returned by a tool
call, opens it in a tab of its own through the same tab machinery, with no
lightbox or modal.

## Related code

- `internal/server/files.go` `readFile`, `openRegular`, `text`, `maxFileSize`
  — reads a file under the session's directory through `os.Root` and refuses a
  binary one with `errBinary`.
- `internal/server/methods.go` `readFile`, `fileRoot`, `fileParams`,
  `imageSession` — `workspace/read_file` and `session/image`.
- `internal/agent/agent.go` `imageTypes`, `NewImage` — the one rule for what
  an image is: PNG, JPEG, GIF, or WebP, typed from its bytes.
- `cmd/ox/main.go` `handler`, `image` — the `/images/{session_id}/{image_id}`
  route, which asks oxd for an image on a connection of its own so image data
  never travels `/events`, and serves it with its type and `nosniff`.
- `cmd/ox/web/src/FileView.tsx` — polls `workspace/read_file` on the page's
  clock and shows text, highlighted or as Markdown, or the error.
- `cmd/ox/web/src/tabs.ts` `Tab`, `tabKey`, `openTab` — the layout's tabs;
  `openTab` shows an open tab with the same key instead of adding one.
- `cmd/ox/web/src/TabArea.tsx` `icons`, `GroupView`, `labelOf`, `titleOf`,
  `PhoneBar` — what each tab kind shows and is labeled.
- `cmd/ox/web/src/SessionView.tsx` `StoredImage`, `MessageBubble`, `ToolCall`
  — the transcript's stored images.
- `cmd/ox/web/src/ox.tsx` `control` — the page's cached `SessionControl` per
  session, whose `edit` changes its layout.

## Decisions

- **Two kinds of image tab.** A file tab (`kind: "file"`) whose file is an
  image shows the file on disk, live, as any file tab does. A transcript image
  opens a new tab kind, `{ kind: "image"; id: string; label: string; title?:
  string }`, keyed `image:<id>`, which shows the stored image through the
  existing `/images` route. A stored image never changes, so this tab needs no
  polling. Clicking the same transcript image again shows its tab, because
  `openTab` already dedupes by key. The label and tooltip are copied into the
  tab when it opens; they come from the tool call's input or the attachment,
  neither of which changes.
- **Transcript images show what the agent received**, not the file at the
  tool's path: a prompt attachment has no path, a tool's path may lie outside
  the session's directory, and the file may have changed or gone since. A
  tool image's tab is labeled with the base name of the tool input's
  `file_path` when that is a string, with the full path as its tooltip, and
  with the tool's label otherwise (an MCP screenshot tool, say). An attached
  image's tab is labeled `Attachment`, matching its `alt`. Product question 1.
- **Whether a file is an image is decided by oxd from its bytes**, by the
  rule `NewImage` already applies, so a PNG without an extension shows and an
  SVG stays text. `agent.ImageType(data []byte) (string, bool)` returns the
  type from the first 512 bytes, as `http.DetectContentType` reads them;
  `NewImage` calls it. Other binary files stay "file is binary".
- **`workspace/read_file` answers an image file with a version, not its
  bytes.** Its result is `{"text": ...}` for text, as today, or
  `{"image_version": ...}` for an image: the file's modification time in
  nanoseconds and its size, joined with `-`, taken from the open file's
  `Stat`. `readFile` still reads the first `maxFileSize+1` bytes, asks
  `ImageType` of them, and only for a non-image falls through to `text`.
  The page polls this as it polls text, so a changed image reaches the tab
  within about a second, and a deleted one shows its error, with no image
  bytes on `/events`. `readFile` returns one of two result types,
  `textFile{Text}` or `imageFile{ImageVersion}`, so a reply carries exactly
  one of the two fields. On the page the result type is
  `{ text: string } | { image_version: string }`.
- **The bytes come from a new method on their own connection.**
  `workspace/read_image` takes `fileParams`, checks the path and root exactly
  as `workspace/read_file` does, reads at most `maxImageSize+1` bytes, and
  returns `{mime_type, data}` as `session/image` does, or `-32000` with
  `file is not an image` or `image is larger than 10 MiB`. The relay serves it
  at `GET /workspace-image?session_id=…|workspace_id=…&path=…&v=…`, forwarding
  the root and path and ignoring `v`, which exists only to change the URL when
  the version changes. The relay's `image` handler becomes a helper,
  `serveImage(w, req, method, params, cacheControl)`, that both routes call.
  `/images` keeps its immutable caching; `/workspace-image` sends
  `Cache-Control: no-store`, since its URL does not pin the bytes. If the file
  changes between the poll and the fetch, the tab shows the newer bytes and the
  next poll's new version loads them again; no state needs reconciling.
- **Size limit.** An image file up to 10 MiB shows, the limit on a prompt's
  images, so a typical Retina screenshot opens. `maxImageSize = 10 << 20` in
  `files.go`; `readFile` checks it against `Stat`'s size, `readImage` against
  the bytes read. Text keeps its 1 MiB limit.
- **One image view.** `FileView.tsx` exports `ImageView(props: { src: string;
  alt: string })`, a `viewer` section with the image centered and scaled down
  to fit the pane, never up. `FileView` shows it for an `image_version` result;
  `GroupView` shows it for an `image` tab. It sits in the `Switch` beside the
  Changes and file matches, so a file tab and an image tab never show at once.
- **Clicking a transcript image.** `StoredImage` wraps its `<img>` in a
  `<button type="button" class="image" aria-label="Open image">` and gets the
  tab to open from its caller: `MessageBubble` passes
  `{ kind: "image", id, label: "Attachment" }`, `ToolCall` passes the label
  above. It opens it with `useOx().control(sessionId).edit((l) => openTab(l,
  tab))`, the session's cached control, so `Transcript` and its callers keep
  their signatures. A prompt the page has sent and oxd has not reported shows
  local files, not stored images, and stays unclickable. The tab opens in the
  focused group, as a file opened from the tree does.
- **Tab chrome.** The `image` kind's icon is Lucide's `image`, added to
  `icons` and to `style.css` as the other Lucide icons are; it has no actions,
  and `labelOf` and `titleOf` return its `label` and `title`. A file tab whose
  file is an image keeps the `file` icon and the word wrap button, which
  changes nothing there; hiding the button would need the tab strip to learn
  what the file's read returned.
- **Requirements.** *File viewer* and *Tabs* change, and *Images in the
  transcript* is added (below). *File viewer updates* holds for image files
  through the polled version. *Change diffs* is unchanged: a binary diff still
  says so, and its Open button now opens an image file's tab as a picture.
  Tabs keep their lifecycle: an image tab lasts through switching views and
  reconnecting, carries with the layout, and goes on reload. An archived
  session's images still open, since `session/image` serves them. A second
  page has its own layout and is unaffected. A lost `read_file` reply leaves
  the last answer showing, as for text. A failed image fetch shows the
  browser's broken image until the next poll's answer replaces it.
- **Construction.** A `read_file` reply has exactly one of `text` and
  `image_version`, by its Go result types and the page's union. An image the
  relay serves from the workspace is one of the four types and lies within the
  session's directory, by `NewImage` and `os.Root`, the same checks as
  `readFile`.
- **Ownership.** No new state in oxd. The page's new state is the `image` tab,
  owned by the session's layout in `SessionControl`, with the same lifetime
  and cleanup as every tab.
- **Trust boundaries.** `GET /workspace-image` is reachable by whoever can
  reach ox's listener, behind `checkHost`, as `/images` is, and without
  cross-origin protection, as `/images` is. It reads only a regular file inside
  a session's directory or a workspace's path, through `os.Root`, so a symlink
  out of it fails, and serves only PNG, JPEG, GIF, or WebP bytes with their
  sniffed type and `nosniff`, so an HTML or SVG file is never served as active
  content. Another site could embed the URL only by knowing a random session
  or workspace ID, and could not read the pixels.

## Check your assumptions

1. **A transcript image opens what the agent received.**
   - **Plan:** Clicking an image in the transcript opens a tab showing that
     stored image, labeled with the file name the tool read (full path as its
     tooltip), or the tool's name when it read no file, or "Attachment" for an
     image attached to a prompt. Clicking it again shows the same tab. It works
     for attachments, files outside the workspace, and files changed or deleted
     since.
   - **Alternative:** When a tool read a file inside the session's folder,
     open that file's own tab instead, showing the file as it is now, the same
     tab the file tree opens. The user gets one tab per file and live updates,
     but the picture may no longer be what the agent saw, and images from
     outside the folder and attachments would still need the stored-image tab,
     so clicks would behave two ways.

2. **Image files up to 10 MiB show.**
   - **Plan:** An image file shows in its tab up to 10 MiB, the limit on a
     prompt's images, so ordinary screenshots open. Text stays limited to
     1 MiB.
   - **Alternative:** Keep 1 MiB for images too. Simpler to state, but many
     Retina screenshots would open to "file is larger than 1 MiB".

3. **Requirement text.** *File viewer* and *Tabs* change, and *Images in the
   transcript* is added, as written under Requirement changes.

## Test plan

- Server: extend `TestWorkspaceFiles` in `internal/server/methods_test.go`.
  Its fixture gains `pic.png` (an 8×8 PNG) and `big.png` (a PNG header padded
  past 10 MiB). Assert `workspace/read_file` on `pic.png` returns an
  `image_version` and no `text`; the same version on a second read; a
  different version after the file is rewritten with other bytes; `big.png`
  refused with `image is larger than 10 MiB`; `bin.dat` still `file is binary`.
  Assert `workspace/read_image` on `pic.png` returns `image/png` and its bytes,
  through `workspace_id` and `session_id`; `src/main.go` refused with `file is
  not an image`; `big.png`, `../x`, an absolute path, and `leak` refused as for
  `read_file`. Add `workspace/read_image` to the loop over the selector errors.
- Relay: extend `TestImageServesOxdImage` in `cmd/ox/main_test.go`. The
  stand-in records each request's method and params. Assert
  `/workspace-image?session_id=s1&path=a/b.png&v=1` asks `workspace/read_image`
  with `session_id` and `path` and no `v`, and serves the bytes as `image/png`
  with `nosniff` and `Cache-Control: no-store`; the `workspace_id` form forwards
  `workspace_id`; a `-32001` answer is a 404; a foreign host is a 403.
- e2e, file tree: a `clocked` test in `cmd/ox/web/e2e/workspace.spec.ts` beside
  "the pane shows changes on disk…": write `pixel` (1×1) as `pic.png`, open it
  from the tree, expect an image in the pane with `naturalWidth` 1; overwrite
  it with an 8×8 PNG and run the clock a second; expect `naturalWidth` 8.
- e2e, transcript: a test in `cmd/ox/web/e2e/session.spec.ts` beside "an
  image a tool call returns shows…": send `read image`, click the image under
  the Read call, expect an active tab `red.png` whose pane image loads with
  `naturalWidth` 8; click the chat tab, click the image again, expect one
  `red.png` tab, active. Then send a prompt with `attachPixel`, click its image,
  expect an active `Attachment` tab whose image loads.

## Implementation plan

1. `internal/agent/agent.go`: add `ImageType`; `NewImage` calls it.
2. `internal/server/files.go`: add `maxImageSize`, `errImageTooLarge`,
   `errNotImage`, the `textFile` and `imageFile` result types; `readFile`
   returns one of them as decided; add `readImage(dir, file string)
   (agent.Image, error)` using `openRegular`.
3. `internal/server/methods.go`: `readFile` replies with `readFile`'s result;
   add `readImage` for `workspace/read_image` beside it, and its dispatch case.
4. `cmd/ox/main.go`: extract `serveImage`; add `GET /workspace-image` and its
   handler, which forwards `path` and whichever of `session_id` and
   `workspace_id` the query has; update `handler`'s comment.
5. Server and relay tests from the test plan.
6. `cmd/ox/web/src/protocol.ts`: `workspace/read_file`'s result becomes the
   union. The page never calls `workspace/read_image`, so its method table
   gains no entry, as it has none for `session/image`.
7. `cmd/ox/web/src/tabs.ts`: the `image` tab kind and its `tabKey`.
8. `cmd/ox/web/src/FileView.tsx`: `ImageView`; `FileView` shows it for an
   `image_version` result, with `src` `/workspace-image?` and the root, path,
   and version as search params, and `alt` the path.
9. `cmd/ox/web/src/TabArea.tsx`: `icons.image`; a `Match` for an `image` tab
   showing `ImageView` with `/images/<session>/<id>`, the session ID taken
   from `area.props.root`. An image tab opens only from a session's
   transcript and a session's layout never passes to a draft, so its root is
   always `{ session_id }`; the `Match` narrows on `"session_id" in root`;
   `labelOf` and `titleOf`.
10. `cmd/ox/web/src/SessionView.tsx`: `StoredImage` takes the tab to open and
    renders the button; `MessageBubble` and `ToolCall` pass it.
11. `cmd/ox/web/src/style.css`: `.image` icon; the image button (no border,
    padding, or background, pointer cursor, focus ring); `.images > img`
    becomes `.images img`; the image pane (centered, `max-width` and
    `max-height` 100%, `object-fit: contain`).
12. The two e2e tests.
13. `docs/functional-requirements.md`: the approved text below.
14. Documentation updates below.

## Requirement changes

- **Changed:** **File viewer.**
  - Old: Clicking a file in the file tree, anywhere on its row but its counts,
    opens it as a tab, and marks its row. The pane shows the file's text, or
    why, when the file is binary, larger than 1 MiB, not UTF-8 text, or cannot
    be read, and reads nothing outside the file tree's directory.
  - New: Clicking a file in the file tree, anywhere on its row but its counts,
    opens it as a tab, and marks its row. The pane shows the file's text, or
    the picture for a PNG, JPEG, GIF, or WebP image up to 10 MiB, or why, when
    the file is any other binary file, text larger than 1 MiB, not UTF-8 text,
    or cannot be read, and reads nothing outside the file tree's directory.
- **Changed:** **Tabs.**
  - Old: … the Changes view, opened from the top of the file tree or a changed
    file's counts, with the total lines added and removed on its tab; and a tab
    for each open file. …
  - New: … the Changes view, opened from the top of the file tree or a changed
    file's counts, with the total lines added and removed on its tab; a tab for
    each open file; and a tab for each image opened from the transcript. …
    (The rest of the requirement is unchanged.)
- **Added:** **Images in the transcript.** Clicking an image in the transcript,
  attached to a prompt or returned by a tool call, opens it as a tab showing
  the image as the agent received it; clicking it again shows that tab.

## Documentation updates

- `docs/protocol.md`: `workspace/read_file` returns `text`, or
  `image_version` for a PNG, JPEG, GIF, or WebP file up to 10 MiB, with the
  `image is larger than 10 MiB` error and an image example; a new
  `workspace/read_image` section after it.
- `docs/architecture.md`: the relay's routes table gains
  `GET /workspace-image`, fetched via `workspace/read_image` on its own socket,
  and the diagram's browser edge names it.
