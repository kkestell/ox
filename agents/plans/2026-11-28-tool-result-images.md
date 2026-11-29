# Show images Claude's tools return in the transcript

## Goal

When Claude reads an image file, the transcript shows only the tool call
(`Read /tmp/a.png`) and an empty result. The image Claude saw is dropped where
Ox parses the `tool_result` block. Show each image a top-level tool result
returns under its tool call, live and after a reload or restart. Claude only;
Ur's shell tool never returns images.

Resolves [#224](https://github.com/kkestell/ox/issues/224).

## Related code

- `internal/claude/messages.go` `toolResults()` — parses `tool_result` blocks
  and keeps only text blocks.
- `internal/claude/agent.go` `userMessage` — publishes each top-level
  `tool_result` update.
- `internal/agent/agent.go` — `Update` (its `Images []string` carries a
  prompt's image IDs), `Input.Images []Image`, `Input.ImageIDs`, and `Image`,
  which marshals as its ID.
- `internal/server/methods.go` `decodeImages`, `imageTypes` — the rule that an
  image is PNG, JPEG, GIF, or WebP, taken from its bytes; `imageSession` serves
  `session/image`.
- `internal/server/session.go` `sendPrompt` (assigns image IDs and stores the
  bytes), `deleteImages`, and `update` (records history, broadcasts, deletes a
  cancelled prompt's images).
- `internal/store/store.go` `images` table (`ON DELETE CASCADE` with the
  session), `AddImages`, `Image`, `DeleteImages`.
- `cmd/ox/main.go` `image` — the `/images/{session_id}/{image_id}` relay route,
  served with the stored type, `nosniff`, and immutable caching.
- `internal/fake/fake.go` — the fake harness the server tests and e2e use.
- `cmd/ox/web/src/protocol.ts`, `snapshot.ts` (`Entry` tool, `apply`), and
  `SessionView.tsx` (`ToolCall`, `MessageBubble`'s stored `<img>`).
- `cmd/ox/web/src/style.css` lines 569–571 (`.prompt .images`) and 580–602
  (`details.tool`). Neither is in the composer or settings rules #172 changes.

## Decisions

- **One field for a result's images.** `Update.Images` becomes `[]agent.Image`.
  An `Image` already marshals as its ID, so every update on the wire and in
  history still carries an array of image ID strings, and prompt updates are
  unchanged for clients. `Image` gains `UnmarshalJSON`, which reads the ID, so
  history read back holds IDs only. An update the harness publishes carries
  the bytes in memory; a second field for the bytes beside the IDs would be one
  fact in two places. `Input.Update` passes `i.Images` through, and
  `Input.ImageIDs` goes.
- **The session stores every image.** The harness delivers decoded bytes and a
  type, with no ID. `session.update`, on the session goroutine, gives each image
  of a `tool_result` update an ID and stores it with `store.AddImages` before it
  records or broadcasts the update, through one helper, `storeImages`, that
  `sendPrompt` also uses. So the session is the only writer of the `images`
  table, as it is today, and no page can see an image ID before
  `session/image` can serve it. If the store write fails, the session logs it
  and publishes the result without its images; the text still shows.
- **One image rule.** `agent.NewImage(data []byte) (Image, bool)` takes the
  type from the bytes with `http.DetectContentType` and accepts only PNG, JPEG,
  GIF, and WebP. `decodeImages` and the Claude parser both use it, and
  `imageTypes` moves into `agent` with it. The 10 MiB total stays a prompt
  limit in `decodeImages`; Claude bounds the images its tools return.
- **What the parser keeps.** `toolResults()` keeps, in order, each `image` block
  with a `base64` source whose data decodes and passes `NewImage`. It drops
  `url` sources, so the page never loads a remote address, and drops anything
  else, as it drops non-text blocks today. The text still joins the text
  blocks. Results of subagent calls and of calls an interrupt stopped stay
  unpublished, images included.
- **Requirements.** *Tool calls* changes (below). The image shows when the
  `tool_result` update arrives and, after a reload, reconnect, or restart, from
  `session/get`'s history, since the update and the image rows are stored
  before the broadcast. A second page sees the same update. *Prompts as sent*
  keeps its behavior.
- **Construction.** An image ID in any update names a stored image: the only
  updates with images are prompt lifecycle updates, whose images `sendPrompt`
  stores before `Send`, and `tool_result` updates, whose images `update` stores
  before recording. An image's type is one of the four, because the only way to
  make an `Image` from outside data is `NewImage`.
- **Ownership.** New stored rows: tool-result images in the existing `images`
  table. Owner: the session goroutine. Needed so the user sees what Claude read,
  including after a restart. Races: none, since the store write precedes the
  record and broadcast on the same goroutine. Cleanup: deleting the session
  cascades; archiving keeps them with the history; a tool result is never
  cancelled, so nothing else deletes them.
- **Claude Code.** `docs/harnesses/claude-code.md` "`user`" records that a
  `tool_result`'s `content` is a string or an array of `text`, `image` (base64
  or `url` source), and other blocks. The live probe for this plan
  (2.1.332, Haiku) found that a Read of a PNG answers with an array of one
  `{"type":"image","source":{"type":"base64","media_type":"image/png","data":...}}`
  block and no text block. "Long lines" already records that base64 images make
  long stdout lines, which the reader handles.
- **Trust boundaries.** The bytes come from files Claude reads, and the page
  loads them from Ox's own origin through `/images`. Typing them from their
  bytes and keeping only the four raster types means an SVG or HTML file is
  never served as active content; the relay already sends `nosniff`.

## Check your assumptions

1. **The image shows without expanding the tool call.**
   - **Plan:** The tool call's row stays as it is, and the image shows beneath
     it at the size of an attached prompt image, so the user sees what Claude
     saw while scrolling. Expanding the call still shows its input and any
     text the result has.
   - **Alternative:** Show the image only inside the expanded call, as the
     result's text is. The transcript stays compact, but the user must open
     each call to see what Claude looked at.

2. **Requirement text.** *Tool calls* changes as written under Requirement
   changes.

## Test plan

- Claude harness: extend `TestTopLevelToolCallsArePublished` in
  `internal/claude/prompt_test.go`. Its `t1` result gains a base64 PNG `image`
  block, a `url` image block, and a base64 block whose data is not an image,
  beside its existing bare `{"type":"image"}`. Assert the update carries
  exactly one image, typed `image/png`, with the PNG's bytes, and the text
  `a\nb`.
- Server: a new `TestToolResultImages` in `internal/server/methods_test.go`,
  beside `TestPromptImages`, using the fake's new `read image` prompt. Assert
  the `tool_result` update carries one image ID, `session/image` serves it as
  `image/png` with the fake's bytes, and `session/get`'s history names the same
  ID on the `tool_result`. `TestPromptImages` keeps passing with its
  comparisons adjusted to the new `Images` type.
- e2e: a test in `cmd/ox/web/e2e/session.spec.ts` that sends `read image`
  under the fake harness and expects an image under the collapsed Read call
  that has loaded (`naturalWidth > 0`), and the same after a reload.
- Live: a section in `TestLive` (`internal/server/live_test.go`) beside
  "image prompt" that writes the red PNG into the session's workspace, asks
  Haiku to read it, and asserts the `tool_result` update carries one image
  ID that `session/image` serves as `image/png`.

## Implementation plan

1. `internal/agent/agent.go`: move `imageTypes` here; add `NewImage`; add
   `Image.UnmarshalJSON`; change `Update.Images` to `[]Image` with its comment
   covering `tool_result`; make `Input.Update` pass `i.Images`; delete
   `Input.ImageIDs`. Update the `Image` doc comment: an image attached to a
   prompt or returned by a tool.
2. `internal/server/methods.go`: `decodeImages` uses `agent.NewImage`. Update
   `imageSession`'s comment.
3. `internal/server/session.go`: add `storeImages(images []agent.Image)
   ([]agent.Image, error)`, which assigns IDs and calls `AddImages`; use it in
   `sendPrompt`. `deleteImages` takes `[]agent.Image`. In `update`, before
   `history.record`, store a `tool_result` update's images and on failure log
   with the session ID and clear them.
4. `internal/server/transcript.go`: no behavior change; it compiles against the
   new type.
5. `internal/claude/messages.go`: `toolResult` gains `Images []agent.Image`;
   `toolResults()` parses `image` blocks as decided. `internal/claude/agent.go`
   `userMessage` puts them on the update.
6. `internal/fake/fake.go`: a `read image` prompt publishes a `Read` `tool_use`
   with `{"file_path":"red.png"}`, then a `tool_result` with empty text and one
   8×8 red PNG encoded with `image/png`, then the echo reply. Add it to the
   fake's doc comment.
7. Tests from the test plan for steps 1–6, and `TestPromptImages`'s
   adjustments.
8. `cmd/ox/web/src/protocol.ts`: the `tool_result` update gains
   `images?: string[]`. `snapshot.ts`: the tool entry's `result` becomes
   `ToolResult & { images?: string[] }`, set from `{ ...u.result, images:
   u.images }`, so images exist only with a result.
9. `cmd/ox/web/src/SessionView.tsx`: add a `StoredImage` component
   (`<img src={`/images/${sessionId}/${id}`}>`) used by `MessageBubble`, alt
   "Attachment", and by `ToolCall`, alt "Tool result". `ToolCall` takes
   `sessionId` and renders a `<div class="images">` after its `<details>` when
   the result has images. The result's `<pre>` shows only when its text is not
   empty, so an image-only result adds no empty box to the expanded card.
10. `cmd/ox/web/src/style.css`: generalize `.prompt .images` and its `img` rule
    to `.images` so both places share them; keep `.prompt:has(> .images)`.
11. The e2e test, then the live section.
12. Documentation updates below.

## Requirement changes

- **Changed:** **Tool calls.**
  - Old: Each tool call shows its name, a summary of its input, and whether it
    is running, done, failed, or stopped; expanding it shows the full input and
    the result's text. Expanding or collapsing a tool call keeps its summary
    where it was on screen.
  - New: Each tool call shows its name, a summary of its input, and whether it
    is running, done, failed, or stopped, with any images its result returns,
    such as a picture the agent read, shown beneath it; expanding it shows the
    full input and the result's text. Expanding or collapsing a tool call keeps
    its summary where it was on screen.

## Documentation updates

- `docs/protocol.md`: the `tool_result` row gains `images`: image IDs for a
  result that returned images; `session/send`'s note that the daemon stores
  images and `session/image`'s text cover images a tool result returned, not
  only a prompt's.
- `docs/architecture.md`: the `store` row's "prompt images" becomes "images",
  the `/images` route row says "an image", and the Fake agent table gains
  `read image`.
- `docs/harnesses/claude-code.md` "`user`": a Read of an image file answers
  with an array of one base64 `image` block and no text (2.1.332, Haiku).
