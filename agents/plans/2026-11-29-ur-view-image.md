# Show images Ur reads in the transcript

## Goal

Ur cannot look at an image: its only tool is `shell`, whose output reaches the
model as text. Give Ur a `view_image` tool that takes a file path and shows the
model the image, and show that image beneath the call in the transcript, as
Claude's Read already does. Resolves
[#225](https://github.com/kkestell/ox/issues/225).

## Related code

- `internal/ur/engine/turn.go` — `next` routes each call to Ox's tools or
  `shell`; `answer` publishes and saves a call's outcome. `view_image` joins
  the routing and its outcome carries images through `answer`.
- `internal/ur/engine/shell.go` — `shellTool`, `parseShell`, and `outcome`,
  the patterns `view_image` follows.
- `internal/ur/engine/conversation.go` — `messages` derives the request from
  the saved entries: merges assistant runs and answers open calls with
  `stopped` before a user entry. It gains the rule that places a tool result's
  images.
- `internal/ur/engine/stream.go` — `message` and `content`; `content` already
  marshals images as `image_url` parts.
- `internal/ur/engine/engine.go` — `tools`, `publish`, `emit`.
- `internal/ur/engine/instructions.go` — the system message names `shell`.
- `internal/ur/wire/wire.go` — `Event`; `Image` already carries image data for
  inputs.
- `internal/ur/agent.go` — `handle` and `update` turn ur's events into
  `agent.Update`s.
- `internal/agent/agent.go` — `agent.Image` marshals as its ID alone, so a
  `tool_result` update's images cannot cross the wire inside `Update`;
  `NewImage` and `ImageType` are Ox's one image-type rule.
- `internal/server/session.go` (`update`) — already stores a `tool_result`'s
  images and replaces them with IDs before recording and broadcasting (#227).
  No change.
- `cmd/ox/web` — already shows a `tool_result`'s images (#227). No change. The
  call shows its name as it arrives, `view_image`, with its path as the
  summary; `toolInput.ts`, which worktree H3fihr9du13 is editing, is not
  touched.

## Decisions

- **Tool.** `view_image` takes one argument, `path`, absolute or relative to
  the session's workspace. It reads a regular file of at most 10 MiB
  (`maxImageBytes = 10 << 20` in the engine) whose bytes `agent.ImageType`
  calls PNG, JPEG, GIF, or WebP. Every catalog model is offered it; the parent
  session checked each pinned provider accepts `image_url` user content.
- **Reading.** The loop goroutine reads the file synchronously, as it answers
  an invalid call at once: `os.Stat` first refuses anything but a regular file,
  so a FIFO or device never blocks the open; then it reads through
  `io.LimitReader(f, maxImageBytes+1)` and refuses more than the limit. Because
  the call is answered within one event, an interrupt or stop can never land
  between its `tool_use` and `tool_result`, so `view_image` has no stopped
  variant.
- **Outcomes the model reads.** Success: `Viewed <path> (<mime type>, <n>
  bytes). The image follows.` Refusals, each with `isError`:
  `arguments: …` from parsing (missing `path`, unknown field, trailing data,
  not an object), the `os` error for a file that cannot be stat'ed or read,
  `<path> is not a regular file`, `<path> is <n> bytes; view_image takes
  images up to 10 MiB`, `<path> is not a PNG, JPEG, GIF, or WebP image`. A
  refusal never returns the file's contents.
- **Approval.** `view_image` runs without asking in both permission modes, as
  Ox's tools do in Ur and Claude's Read does in Manual (product question 1).
  It can read only images, so it cannot leak a file's text.
- **How the model receives the image.** Probed live on 2026-11-29 against every
  pinned provider (DeepSeek V4.1 Flash on inference-net/us, GLM 5.3 Flash on
  cohere/nvfp4 and deepinfra/fp4, Muse Spark 1.3 on meta): an image in a
  `tool` message's content parts is not seen on cohere/nvfp4 or meta, while a
  text `tool` message followed by a `user` message with the image is seen on
  all four, both as the last message and followed directly by another `user`
  message. So the request carries the tool result as text and the image in a
  following `user` message.
- **Construction: where the image message goes.** The saved conversation keeps
  one entry per call: the `tool` entry holds the outcome's text and its images
  as data URLs in `content.Images`. `conversation.messages` is the one place
  that places them: it strips images from each `tool` message and collects
  them, then appends one `user` message, the image message, holding every
  collected image, in call order, with the text
  `These are the images view_image returned above, in the order of its calls.`
  It appends the image message before the next non-`tool` message, after the
  `stopped` answers a user entry adds, or at the end of the entries. So every
  `tool` message stays directly after the assistant message whose calls it
  answers, including when a response's later call was stopped, and the image
  message is rebuilt the same way after a park, a stop, or an `oxd` restart.
  No request ever sends a `tool` message with image parts. The `content` and
  `messages` doc comments say so.
- **Construction: images across the wire.** `wire.Event` gains
  `Images []Image` (`json:"images,omitempty"`), set only on an `update` event
  for a `tool_result`. The adapter's `update` is the boundary: it replaces
  `Update.Images` with `e.Images` converted through `agent.NewImage`, and
  breaks the protocol on images with any other update type or bytes that are
  not PNG, JPEG, GIF, or WebP. The session goroutine then stores them as it
  does Claude's (#227).
- **Ownership.** One stored field: a `tool` entry's images in Ur's conversation
  file. Owner: the engine loop, which appends entries. User-visible behavior:
  Ur still sees an image it viewed after the session parks and resumes or
  `oxd` restarts. Races: none; only the loop appends. Cleanup: the file is
  removed with the session, as today. No state, timer, retry, or lock is
  added.
- **Requirements.** **Tool calls** and **Images in the transcript** already
  cover showing and opening the image, and hold as for Claude: the update is
  recorded with image IDs, so reloads, reconnects, and a second page see the
  same images. **Ur sessions** (parks and resumes its conversation) holds
  through the image message rule above. **Permission modes** holds: the user
  approves each call the agent asks about, and `view_image` does not ask. The
  new behavior gets its own requirement under Ur.
- **Trust boundaries.** The model can read any image file the user can read,
  inside or outside the workspace, without asking, as `shell` in Auto already
  can. Contents of non-image files never leave the engine.
- **Formats.** The four Ox takes elsewhere. SVG is text, which Ur reads with
  `shell`; HEIC, BMP, TIFF, and PDF are refused.

## Check your assumptions

1. **Ur looks at images without asking.**
   - **Plan:** When Ur views an image file, it does so without an approval card
     in Manual and in Auto, anywhere the user can read, the way Claude reads
     files in Manual. Only image files can be read this way, so no text leaves
     the machine through it.
   - **Alternative:** Ask in Manual, as Ur's shell commands do. Every screenshot
     Ur checks would cost a click, and a denied view would need its own answer
     to the model.
2. **New requirement under Ur.** Adds **Ur's image viewing** with the text in
   Requirement changes.
   - **Plan:** The requirement states what Ur can view, that it does not ask,
     that the transcript shows the image, and that Ur keeps seeing it after a
     park.
   - **Alternative:** No requirement; the behavior would rest on **Tool calls**
     alone, and a regression in approval or resume would not read as a broken
     requirement.

## Test plan

- New `TestViewImage` in `internal/ur/ur_test.go`, since no existing test
  reaches the tool. It writes a real PNG (encoded with `image/png`) into the
  workspace. Subtests:
  - **shown and sent:** in Manual, the model calls
    `view_image {"path":"red.png"}`; no `approval` update; `tool_use` input is
    `{"path":"red.png"}`; `tool_result` is not an error and its `Images` hold
    one `image/png` image with the file's bytes. The follow-up request's
    messages are system, user, assistant with the call, `tool` with string
    content, then `user` with the `image_url` data URL and the image message
    text. After `r.agent.Stop()` and `r.launch(token)`, the next prompt's
    request has the same image message before the new user prompt.
  - **absolute path:** a PNG in another temp directory, named by absolute path,
    is viewed.
  - **later call stopped:** in Manual, one response calls `view_image`, then
    `shell`; the shell call asks; an interrupt ends the turn; the next prompt's
    request orders assistant, `tool` (view_image), `tool` (`stopped`), `user`
    (image), `user` (prompt).
  - **refused:** a table of a missing file, a directory, a text file, a sparse
    file over 10 MiB (made with `Truncate`), arguments without `path`, and
    arguments with an unknown field. Each `tool_result` is an error with its
    reason and no images, the turn ends with the model's reply, and the next
    request has no image message.
- `TestOxTools` "offered and run without approval" and `TestInstructions`:
  tool names become `shell`, `view_image`, then Ox's.
- `TestUnexpectedExit` gains a case "images on another update": the stand-in
  writes an `update` event of type `text_delta` with `images`; the agent ends
  with `Ur broke its protocol: images on a "text_delta" update`.
- `TestLiveUr` in `internal/server/live_test.go`, in Manual before the shell
  step: write a 128×128 red PNG to the workspace and ask Ur to use `view_image`
  on it and reply with its colour in one word. Assert no `approval`, a
  `tool_use` named `view_image`, a `tool_result` with one image ID, and a reply
  containing "red" case-insensitively. This observes the image reaching the
  model through OpenRouter and back to the client.

## Implementation plan

1. `internal/ur/wire/wire.go`: add `Images []Image` to `Event`, commented as an
   `update` event's `tool_result` images.
2. `internal/ur/agent.go`: pass `e.Images` from `handle` to `update`; there set
   `u.Images` from them through `agent.NewImage`, and return the protocol
   errors named under Decisions.
3. `internal/ur/engine/view_image.go` (new): `viewImageTool` definition (name
   `view_image`; description: shows the model a PNG, JPEG, GIF, or WebP image
   file of at most 10 MiB, such as a screenshot or diagram; a relative path
   starts at the workspace; text files are read with `shell`; one required
   string `path`; `additionalProperties: false`), `maxImageBytes`,
   `parseViewImage(arguments) (string, error)` following `parseShell`, and
   `viewImage(workspace, path string) outcome`.
4. `internal/ur/engine/shell.go`: `outcome` gains `images []agent.Image`;
   convert the positional `outcome{…}` literals in `shell.go`, `turn.go`, and
   `mcp.go` to keyed fields.
5. `internal/ur/engine/turn.go`: in `next`, route `view_image` to a new
   `e.viewImage(p)` that publishes `tool_use` with the parsed input
   (`{"path":…}`, or `shown` arguments when parsing fails) and answers with the
   outcome. `answer` emits the `tool_result` update with `wire.Event.Images`
   and saves the `tool` entry with the images as data URLs. Factor the data URL
   built in `request` into one helper both use.
6. `internal/ur/engine/conversation.go`: the image message rule in `messages`,
   with its doc comment.
7. `internal/ur/engine/stream.go`: update `content`'s comment: a user or tool
   entry's images; requests carry them in user messages only.
8. `internal/ur/engine/engine.go`: `tools` returns `shell`, `view_image`, then
   Ox's.
9. `internal/ur/engine/instructions.go`: after the `shell` sentence, add that
   Ur looks at an image file, such as a screenshot, with `view_image`.
10. Tests as in the Test plan.
11. Docs as below, then `make docs`.

## Requirement changes

- **Added**, under Ur after **Ur's shell commands**:

  **Ur's image viewing.** Ur can look at a PNG, JPEG, GIF, or WebP image file
  up to 10 MiB anywhere the user can read, without asking for approval in
  either permission mode, and keeps seeing it after the session parks and
  resumes. Any other file, or one too large or unreadable, tells Ur why and the
  turn goes on.

## Documentation updates

- `docs/architecture.md`, "The Ur agent": the `ur` process offers `view_image`
  beside `shell` and Ox's tools and runs it without approval; the conversation
  file keeps a tool outcome's images, and each request carries them in a `user`
  message after the tool results; `ur` reports a `tool_result`'s images beside
  the update.
- `AGENTS.md` source map: add `view_image.go # view_image tool` under
  `internal/ur/engine`.
