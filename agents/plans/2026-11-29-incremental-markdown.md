# Render streaming Markdown incrementally

## Goal

A streaming reply or reasoning block reparses all its text and replaces all its HTML on each delta, and does so while the Thinking row is closed. Work per delta grows with the block's length. After this change a closed Thinking row renders nothing, and an open block or reply parses and replaces only its unfinished last block per delta, with the DOM identical to a whole-text render once the text is complete. Resolves [#235](https://github.com/kkestell/ox/issues/235).

## Related code

- `cmd/ox/web/src/Markdown.tsx` — `renderer()` builds the two markdown-it instances; `Markdown` sets `innerHTML` from `render(props.text)` on every text change.
- `cmd/ox/web/src/snapshot.ts` — `apply` appends `text_delta` and `reasoning_delta` to the last entry's `text`, so a block's text only grows while it streams.
- `cmd/ox/web/src/SessionView.tsx` — the reasoning row (`<details class="reasoning">`) always renders `<Markdown>`; `keepRowInPlace` flips `details.open` in a click handler and measures the summary's position straight after.
- `cmd/ox/web/src/style.css` (`.markdown …` rules) — all selectors are child or descendant selectors on `.markdown`'s direct children (`> :first-child`, `> :last-child`, `:is(p, ul, …)`). They hold as long as the blocks stay direct children of `.markdown`, so no wrapper elements.
- `cmd/ox/web/toolInput.test.mjs` — the pattern for a Node test importing a `.ts` module; `Makefile` `test` lists the suites.
- `cmd/ox/web/e2e/session.spec.ts` ("reasoning shows collapsed…") — the existing Thinking spec.

## Decisions

- **Construction:** a new `src/markdown.ts` (no JSX, so Node tests import it) owns both markdown-it instances (moved from `Markdown.tsx`) and `incremental(md)`, which returns an object with `update(text)`. It holds `settled` (offset into the text), `previous` (the text last seen), and `whole` (latched fallback flag). `update` returns `{ reset, appended, tail }`: whether the container must be emptied, HTML to append permanently, and HTML replacing the previous tail. The component only applies that to the DOM, so the rule lives in one place and is testable without a DOM.
- **Settling rule:** parse `text.slice(settled)` with `md.parse(slice, env)`. Split tokens into top-level blocks (a `level === 0` token with `nesting` 1 through its matching close, or a `nesting` 0 token), each with its `map` start line. Let `last` be the final block. If its start line is newline-terminated in the slice (a `\n` or `\r` follows it), render every block before it with `md.renderer.render(tokens.slice(a, b), md.options, env)`, return that as `appended`, and advance `settled` by the offset of `last`'s start line (found by scanning for `/\r\n?|\n/` the way markdown-it normalizes lines). Otherwise append nothing. The tail is the render of the blocks from `settled` onward. This is correct because a block that begins on a complete line closes every earlier block, a closed top-level block never reopens, and the block at `last` is reparsed from its first line each time, so later text that changes its type (setext heading, table, list continuation) is handled. `"1. a\n\n1"` stays unsettled until `"1\n"`.
- **Reference definitions:** they are global, so when `env.references` is set after any parse, `whole` latches: `update` returns `reset: true`, `appended: ""`, and the whole-text render as `tail`, and every later update renders the whole text as the tail (no settling). Output stays equal to a whole-text render.
- **Non-append changes:** if `text` does not start with `previous` (a prompt, report, file, or approval text replaced by different text), `update` resets `settled` and `whole` and returns `reset: true`. This keeps `Markdown`, which also renders non-streaming text, correct for any input.
- **DOM:** `Markdown` keeps `settledCount` (the container's child-node count after the last append). On each update it removes child nodes beyond `settledCount` (the previous tail), parses `appended` with a `<template>` and appends its nodes, records `settledCount`, then appends the tail's nodes. Blocks remain direct children of `.markdown`, so the CSS is unchanged. Use `createRenderEffect` on `props.text` (compute) with the DOM write in apply so the first paint is not empty; if the `ref` is not set at that point, use `createEffect`. The `file` prop picks the instance once, from an untracked read; no caller changes it while mounted.
- **Closed Thinking row:** the reasoning row holds an `open` signal and renders `<Show when={open()}><Markdown …/></Show>`. Opening mounts `Markdown`, which renders the accumulated text once and then increments; closing unmounts it. `keepRowInPlace` sets `details.open` and measures the summary immediately, but the browser's `toggle` event is asynchronous, so after setting `open` it dispatches a synchronous `toggle` event on the details element and calls `flush()` so the content exists before the measurement. The row's `ontoggle` handler sets `open` from `details.open`; the browser's later `toggle` event repeats the same value.
- **Requirements:** Replies as Markdown and Reasoning hold unchanged: same output, expanding a Thinking row shows the reasoning in full, streaming, with the summary kept in place. A reload or reconnect replaces `entries`; the component sees a text that either extends or does not extend `previous` and handles both.
- **Ownership:** `incremental`'s state belongs to one `Markdown` instance, lives and dies with it, and has no timers or async work. It exists for the streaming cost in the issue; no races.

## Check your assumptions

None.

## Test plan

- Incremental render equals whole-text render (Node test, new `cmd/ox/web/markdown.test.mjs`, importing `src/markdown.ts`): for representative documents (ordered and bulleted lists including a loose list and `"1. a\n\n1\n1. b"`, nested lists, fenced code with blank lines inside and left unclosed mid-stream, tables arriving line by line, setext and ATX headings, blockquotes, an indented code block, hard breaks, a link reference definition after text that uses it, a document ending without a trailing newline), feed the text through `update` in several chunkings (one character at a time, by line, by random sizes from a fixed seed, whole). After each chunk, the concatenation of accumulated `appended` (honoring `reset`) plus `tail` equals `render(prefix)` of the text so far, for both the chat and file instances. A separate case replaces the text with unrelated text and checks `reset`. A case checks that settling happens (the `appended` total grows while a long reply streams, and the tail is only the last block) so the optimization is not silently disabled. A new file is needed because no existing Node suite covers `markdown.ts`.
- Closed Thinking row (e2e, extend "reasoning shows collapsed…" in `session.spec.ts`): before expanding, `thinking.getByText("Count to three.")` has count 0 (not merely hidden); after the click it is visible with the strong element, as today; the existing `top` poll continues to guard the summary staying in place.
- Replies still render as before: existing e2e specs on replies, prompts, reports, and file preview cover the DOM path.

## Implementation plan

1. Create `src/markdown.ts`: move `renderer`, `chat`, `file` from `Markdown.tsx`; add `incremental`.
2. Rewrite `Markdown.tsx` to apply `update`'s result to its container as described.
3. In `SessionView.tsx`, add the `open` signal and `<Show>` to the reasoning row, and the synchronous `toggle` dispatch plus `flush()` in `keepRowInPlace`.
4. Add `markdown.test.mjs`; add it to the `Makefile` `test` target; extend the e2e spec.
5. Run `make test` and `make e2e`.

## Requirement changes

None.

## Documentation updates

- `cmd/ox/web/AGENTS.md` — add `markdown.test.mjs` to the list of Node suites `make test` runs.
