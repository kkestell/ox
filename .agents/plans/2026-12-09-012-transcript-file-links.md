# Open local file links from transcripts in the file viewer

## Goal

A Markdown link in a transcript whose target is a local path, such as `[route](src/route.ts)` or `[route](/Users/sam/atlas/src/route.ts#L20)`, today keeps its raw href, so the browser resolves it against the relay and the relay's static server answers 404. When this work is done:

- A relative link resolves against the directory of the session that wrote the text, and an absolute link is taken as is.
- When the resolved file lies inside the viewing session's directory, the link's href is that file's route, `#<session>/files/<path>`, and clicking it opens Ox's file viewer the way an attached image opens: pushed on the phone so Back returns to the transcript, replaced on the desktop.
- A local link that resolves outside that directory, or cannot be resolved, renders as its text with no link.
- Links with a scheme (`https:`, `mailto:`), protocol-relative links (`//host`), and fragment-only links (`#x`) are unchanged.

## Related code

- `cmd/ox/web/src/markdown.ts` — the one Markdown parser. `renderRow` (prompts, replies, reasoning; cached per row in a `WeakMap`), `renderReply` (message bodies), and `previewMarkdown` (the streaming reply tail, called from the store's projection). Links pass through markdown-it's `normalizeLink`, so a token's `href` is percent-encoded.
- `cmd/ox/web/src/route.ts` — `routeHash` and `parseRoute` own the `#<session>/files/<path>` form; paths are relative to the session's directory.
- `cmd/ox/web/src/files.ts` — file rules (`previewHeading`, `fileLanguage`); the new link rule joins them.
- `cmd/ox/web/src/transcript.ts:95` — `project`, which builds the tail's `previewMarkdown`.
- `cmd/ox/web/src/store.ts:280`, `:362` — the two `project` calls; `listedSession` (`:536`) gives a session's `directory`.
- `cmd/ox/web/src/Transcript.tsx` — `TranscriptView`, `Row`, and the transcript `section`; `MessageRow.tsx` and `ReasoningRow.tsx` render Markdown through `renderReply` and `renderRow`.
- `cmd/ox/web/src/TranscriptImages.tsx` — the existing pattern for opening a view from the transcript: `(layout === "phone" ? open : replace)(route)`.
- `cmd/ox/web/src/navigation.ts` — `open`, `replace`, `back`. A file route reached by a plain hash change is not marked pushed, so Back on the phone would go to the file tree instead of the transcript; the click handler below avoids that.
- `internal/server/files.go:140` — `session/read_file` takes a path relative to the session's directory and refuses anything outside it; no server change is needed.
- `scripts/screenshots.py:188` — the stand-in gives a non-worktree session the directory `/Users/sam/Developer/<workspace>` and a worktree session `/Users/sam/Developer/.ox-worktrees/<id>`.

## Decisions

- **The href is rewritten at render time, not intercepted only on click.** The anchor then carries the real file route, so hovering shows it and Command-click or Open in New Tab opens the file in a new tab. A delegated click handler on the transcript only chooses push or replace, as `TranscriptImages` does.
- **`FileLinks` carries the render context**, defined in `files.ts`:
  ```ts
  // FileLinks says where a Markdown text's local links lead: to files in
  // session's directory, with relative links resolved from base, the directory
  // of the session that wrote the text. Without base, only absolute links resolve.
  export type FileLinks = { readonly session: string; readonly directory: string; readonly base?: string };
  ```
  For the session's own prompts, replies, reasoning, queued input, and sent messages, `base` is `directory`. For a received message, `base` is the sender's listed `directory` (`row.from`), and absent when the sender is not listed. Child sessions that share the checkout therefore link into it, and a sender in another worktree produces plain text rather than opening a same-named file in the wrong checkout.
- **One rule decides a link**, in `files.ts`:
  ```ts
  export type LinkTarget = { kind: "external" } | { kind: "file"; path: string } | { kind: "unavailable" };
  export function linkTarget(href: string, links?: FileLinks): LinkTarget
  ```
  `external` for a scheme (`/^[a-z][a-z\d+.-]*:/i`), `//`, or a leading `#`. Otherwise: drop `?…` and `#…`, percent-decode (`unavailable` on a malformed escape), drop a trailing `:<line>` or `:<line>:<column>`, make it absolute (a leading `/`, else `base` + `/`; `unavailable` without `base` or `links`), normalize `.`, `..`, and empty segments, and return the remainder below `directory` (trailing slash ignored) as `file`. The directory itself, a path outside it, and an empty href are `unavailable`. The comparison is by path string; symlinked spellings of the same directory are not equated.
- **markdown-it applies the rule in a core rule after `inline`**, reading `env.links`: a `file` target's `href` becomes `routeHash({ kind: "session", id: links.session, view: { kind: "file", path } })`; an `unavailable` target's `link_open` and its `link_close` are removed from the inline children, leaving the text; `external` is untouched. Markdown links cannot nest, so a single "dropping" flag pairs them.
- **Line suffixes open the file at its top.** The viewer has no line navigation; scrolling to a line is a separate feature.
- **A link to a folder** opens the viewer, which shows the reader's existing "not a regular file" error, since a path alone does not say it is a folder.
- **The render cache keys on the `FileLinks` object too.** `renderRow`'s `WeakMap` stores `{ links, html }` and re-renders when `links` differs. `TranscriptView` memoizes its `FileLinks` on `[id, directory]`, and memoizes a received row's on the sender's directory through a small `useMemo`'d map keyed by sender ID, so rows render once per session.
- **The store passes `FileLinks` to `project`** so the streaming tail renders links the same way as the finished row: `project(current, updates, reuse?, links?)`, and `store.ts` builds `links` at both call sites from `listedSession(state, load.id)`. When the listing has not arrived, `links` is absent and local links render as text until it does; the finished row renders again with links once `Transcript` has the directory.
- **The click handler lives in `navigation.ts`** as `openFileLink(event: MouseEvent, layout: Layout)`: it returns unless the event is an unmodified primary click on an `a` whose `getAttribute("href")` parses to a session file route; then it calls `preventDefault` and `(layout === "phone" ? open : replace)(route)`. `TranscriptView` puts it on the transcript `section`'s `onClick`.

## Check your assumptions

None.

## Test plan

- `files.test.ts`, new `linkTarget` cases: a relative path; `./` and `../` inside the directory; an absolute path inside the directory, with and without a trailing slash on `directory`; `#L20`, `:20`, and `:20:4` suffixes stripped; `%20` and `%23` decoded (`src/rate%20%231.ts` → `src/rate #1.ts`); an absolute path outside, `../` escaping the directory, the directory itself, a relative path without `base`, a malformed escape, and an empty href are `unavailable`; `https:`, `mailto:`, `//host`, and `#x` are `external`. This is the rule's only unit; no existing test reaches it.
- `markdown.test.ts`, extend "keeps prompt breaks, escapes markup, image alt text and code, and preserves safe links": render with `FileLinks` and assert a relative link's href is `#Aa1/files/src/rate%20%231.ts`, an outside absolute link leaves its text with no `a`, and the existing `https://example.org/` link is unchanged. Extend the streaming test at `:98` to pass `FileLinks` to `previewMarkdown` and assert a local link's route href in a block.
- `transcript.spec.ts`, new `describe("file links")` with its own scene: `Aa1` (workspace `atlas`, directory `/Users/sam/Developer/atlas`, `directories: { Aa1: fileDirectory }`) whose reply links `[notes](docs/README.md)`, `[rate](/Users/sam/Developer/atlas/src/rate%20%231.ts#L1)`, `[hosts](/etc/hosts)`, and `[site](https://example.org)`, and a received message from a listed worktree session `Bb2` linking `[mine](docs/README.md)`. Assert: `notes` has href `#Aa1/files/docs/README.md`; clicking it shows the File preview "Linked notes"; on the phone Back returns to the transcript, and on the desktop the URL is replaced (history length unchanged); clicking `rate` opens "const firstRate = 1;"; `hosts` and `mine` are text with no link role; `site` keeps href `https://example.org/`. New because no existing scene renders a local link and the clicks need their own route assertions; it runs in both projects.

## Implementation plan

1. `files.ts`: add `FileLinks`, `LinkTarget`, and `linkTarget`, with the `files.test.ts` cases.
2. `markdown.ts`: add the core rule reading `env.links`; give `renderRow(row, links?)`, `renderReply(text, links?)`, and `previewMarkdown(source, links?, previous?)` the parameter and pass `{ links }` as env to `render`/`parse`/`renderer.render`; key the `renderRow` cache on `links`. Update `markdown.test.ts`.
3. `transcript.ts`: `project(current, updates, reuse?, links?)` passes `links` to `previewMarkdown`. `store.ts`: build `links` from `listedSession(state, load.id)` at both `project` calls; update `store.test.ts` and `transcript.test.ts` call sites only as their signatures need.
4. `navigation.ts`: add `openFileLink`.
5. `Transcript.tsx`: `TranscriptView` reads the session's directory and the listing, memoizes `FileLinks` for the session and per received sender, passes them through `Finished` and `Row` to `renderRow`, `ReasoningRow`, and `MessageRow` (which passes them to `renderReply`), and sets `onClick` on the transcript `section` to `openFileLink` with `useLayout()`.
6. Add the `transcript.spec.ts` "file links" test. Take desktop and phone screenshots of a reply with file links and of the file opened from one, in dark mode, for the pull request.
