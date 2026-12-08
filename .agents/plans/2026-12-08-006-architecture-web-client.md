# Architecture: the web client in place of the SwiftUI client

## Goal

Deliver the sixth task of
[milestone 1](../../docs/dev/web-ui/milestones/1-foundation.md), its
"Documentation" section: `docs/dev/architecture.md` describes the web client in
place of the SwiftUI client, which commit `d27281b` deleted. Every mention of
Ox.app, SwiftUI, or the iPhone app as a client goes; what `oxd` still does for
the iPhone pairing stays. The web client notes the earlier tasks added become
one `## Web client` section that names its modules, boundaries, state owners,
and cross-component rules, each statement checked against `cmd/ox/web/src` and
`cmd/ox/main.go`.

## Related code

- `docs/dev/architecture.md`: lines 3–14 list five programs, the fifth Ox.app;
  the runtime diagram (18–45) has `app` and `phone` nodes and their edges; the
  package diagram and table (53–153) carry `cmd/pairfront`, a deleted program
  "for the iPhone app", and lack `cmd/ox`; "The Ur agent" (495) opens "Ox.app's
  `oxd` keeps it in a Keychain item"; "The Fake agent" (589–594) says the fake
  serves "the web client's benchmark", which is not in the tree; "Web client"
  (619–707) holds the seven notes, split over Connection, State, Layout,
  Navigation, Streaming bursts, Long lists, and Styling; "SwiftUI client"
  (709–1003) describes the deleted app.
- `cmd/ox/main.go`: imports `internal/config`, `internal/jsonrpc`, and
  `internal/paths`; embeds `web/dist`; routes `GET /`, `GET /events`,
  `GET /images/{session_id}/{image_id}`, and `POST /rpc`.
- `cmd/ox/web/src/main.tsx`: the one caller of `oxd`. On each connection it
  asks `workspace/list`, `harness/list`, and the selected session's
  `session/get`; on a route change to another session, that session's
  `session/get`. A call that fails with `Disconnected` is dropped, since the
  next connection asks again.
- `cmd/ox/web/src/connection.ts` and `scheduler.ts`: the stream's lifecycle,
  `Link` (`connecting`, `connected`, `reconnecting`, `lost`, `unreachable`),
  pending calls, and batches ending at a response.
- `cmd/ox/web/src/store.ts`: `State` (link, listing, catalog, selected
  session's load), `useOx`.
- `cmd/ox/web/src/route.ts` and `navigation.ts`: the hash form of `Route`,
  `depth`, `parent`; `open`, `back`, `useRoute`.
- `cmd/ox/web/src/layout.ts`, `App.tsx`, `DesktopLayout.tsx`,
  `PhoneLayout.tsx`, `columns.ts`, `useColumnWidth.ts`: which layout applies,
  the one component that reads the store and route, the desktop's columns and
  their widths, the phone's stack.
- Shared components: `Button.tsx` (`Button`, `IconButton`), `EmptyState.tsx`,
  `ConnectionNotice.tsx`, `ResizeHandle.tsx`; styling in `tokens.css`,
  `base.css`, the `*.module.css` files, and the Biome plugins in
  `cmd/ox/web/lint/`.
- Links into `architecture.md` from elsewhere point only at `#web-relay`,
  `#agents`, `#the-claude-agent`, `#the-pi-agent`, and `#the-fake-agent`
  (`docs/configuration.md`, `docs/dev/protocol.md`,
  `docs/dev/harnesses/pi.md`). The task keeps all five headings, so no other
  document changes.

## Decisions

- The runtime diagram drops the iPhone node with Ox.app, as the milestone
  asks. `oxd`'s iPhone port and pairing stay described where they are: the
  `pairing` package row, the `Server.connsMu` row, and `protocol.md`'s
  [iPhone pairing](../../docs/dev/protocol.md#iphone-pairing).
- `cmd/pairfront` leaves the package diagram and table: the program is gone
  and served only the iPhone app. `cmd/ox` joins them, with edges to `paths`,
  `config`, and `jsonrpc`, since the programs list names it and the table
  omits it.
- "Web relay" keeps its heading and content; it is `ox`'s Go side and is
  linked from `docs/configuration.md`. "Web client" follows it and covers the
  React app.
- "Streaming bursts" folds into Connection, since batching is
  `connection.ts`'s and the scheduler's work. The other notes keep their
  facts and their headings (`Connection`, `State`, `Navigation`, `Layout`,
  `Long lists`, `Styling`), so the section's own links stay valid. Long lists
  records a decision for the sidebar, file tree, and transcript that later
  milestones build; it stays as written.
- `docs/configuration.md` and `docs/storage.md` still name Ox.app, but link to
  no section this task removes or renames, so they are outside this task's
  edits.

## Check your assumptions

None.

## Test plan

Documentation only; no behavior changes and no test changes. The work checks:

- `make format-docs` leaves `docs/` formatted.
- `grep -nE 'SwiftUI|Ox\.app|OxKit|pairfront|iPhone app' docs/dev/architecture.md`
  finds nothing.
- Every `](#…)` link in `architecture.md` and every `architecture.md#…` link
  in `docs/`, `README.md`, and `AGENTS.md` names a heading that exists.

## Implementation plan

1. **Programs list (lines 3–14).** Four programs: drop the Ox.app bullet. The
   `ox` bullet stays.
2. **Runtime diagram.** Remove the `app` and `phone` nodes and their two
   edges.
3. **Packages.** Remove `pairfront` and its two edges from the diagram and the
   `cmd/pairfront` row from the table. Add `ox["cmd/ox"]` with
   `ox --> paths`, `ox --> config`, `ox --> jsonrpc`, and a table row after
   `cmd/ox-mcp`: "Serving the web client and [relaying](#web-relay) each
   page to `oxd`'s socket." Reformat the table's column width through
   `make format-docs`.
4. **The Ur agent.** Replace "`oxd` owns the OpenRouter API key, in one
   source: Ox.app's `oxd` keeps it in a Keychain item, …" with "`oxd` owns the
   OpenRouter API key, in one source: by default `oxd` keeps it in a Keychain
   item, …", the rest unchanged (`cmd/oxd/main.go` `-openrouter-key-env`,
   `internal/openrouter/keychain_darwin.go`).
5. **The Fake agent.** "for server tests and the web client's benchmark"
   becomes "for server tests and for `oxd -fake`".
6. **Web client.** Rewrite lines 619–707 as one section, in this order:
   - Opening paragraph: the client is a React app in `cmd/ox/web/src` that
     reaches `oxd` only through the [relay](#web-relay): one event stream,
     `GET /events`, carries every line from `oxd`, and each call is a
     `POST /rpc` whose reply arrives on that stream.
   - A module table (Module | Owns), from the Related code list above:
     `main.tsx` (asking `oxd` for what shows, as above), `connection.ts`,
     `scheduler.ts`, `store.ts`, `route.ts` and `navigation.ts`, `layout.ts`,
     `App.tsx` (choosing the layout and what the detail shows: the session,
     "No Session Selected", "Can't Load Session", or "Can't Connect to oxd"),
     `DesktopLayout.tsx` with `columns.ts` and `useColumnWidth.ts`,
     `PhoneLayout.tsx`, the shared components, and `tokens.css` with
     `base.css`.
   - Cross-component rules, as a short list: `main.tsx` is the one caller of
     `oxd`; `App` is the one component that reads the store, the route, and
     the layout, and every other component takes props and renders; each
     fact has one owner, per the table below.
   - A state owner table (Owner | Owns | Access rule): `connection.ts` (the
     stream, its link, pending calls, and lines not yet applied; reports the
     link and each batch to the store); the store (link, listing, catalog,
     selected session's load; replaced on each change, changed only through
     its methods and applied batches); `navigation.ts` (the route, held in the
     URL's hash; the one writer of the page's history); `DesktopLayout` (column
     widths and whether the sidebar and inspector show; React state, reset on
     each load). The phone's level is the route's depth and has no state of
     its own.
   - `### Connection`: the current Connection paragraph, then the Streaming
     bursts paragraph.
   - `### State`, `### Navigation`, `### Layout`, `### Long lists`,
     `### Styling`: the current paragraphs, with the opening paragraph's
     "loads the listing, the catalog, and the selected session" fact kept
     only in the module table.
7. **SwiftUI client.** Delete lines 709–1003, through Notifications.
8. Run `make format-docs` and the checks in the Test plan.

## Documentation updates

- `docs/dev/architecture.md`, as above. No other document links to a section
  this task removes or renames.
