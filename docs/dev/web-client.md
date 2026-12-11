---
covers: >-
  The web client's structure and conventions: its modules and who owns which
  state, its routes and layouts, and the decisions its components follow, each
  with its reason.
does_not_belong:
  - >-
    How a component carries out a decision: CSS mechanics, pixel thresholds,
    row counts, timings, and the code that implements it.
  - >-
    Rules AGENTS.md already gives the web client, such as design tokens,
    linting, and what the iPhone requires.
  - >-
    Measurements and benchmark figures.
  - >-
    How oxd and the relay work, which docs/dev/architecture.md covers, and the
    methods the client calls, which docs/dev/protocol.md covers.
  - >-
    How to test, capture, or profile the client, which
    docs/dev/documentation.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Web client

The web client is a React app in `cmd/ox/web/src`, built by Vite and embedded in
`ox`. It reaches `oxd` only through the [relay](architecture.md#web-relay): one
event stream carries every line from `oxd`, and each call is a `POST` whose
reply arrives on that stream.

## Who owns what

Each fact has one owner. Plain modules hold the rules and state; components take
props and render.

| Owner                 | Owns                                                                                                                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection.ts`       | The event stream and its link state, the calls awaiting replies, and the lines from `oxd` not yet applied.                                                                                                                                                                                                           |
| `calls.ts`            | Every call to `oxd`. Nothing else sends one.                                                                                                                                                                                                                                                                         |
| The store, `store.ts` | Everything components show except the route: the link, the listing, the catalog, the selected session's load and transcript, unsent prompts and their requests, the file tree and preview, the Markdown files showing their source, the open dialog, and the sidebar's section, collapsed groups, and open families. |
| `navigation.ts`       | The route, held in the URL's hash, the page's history, and the file each session not shown had open when the desktop left it.                                                                                                                                                                                        |
| `notices.ts`          | The browser notifications shown and not yet withdrawn.                                                                                                                                                                                                                                                               |
| `DesktopLayout`       | The sidebar's width and whether it shows, and each session's file pane and inspector widths and whether its inspector shows, as React state reset on each mount.                                                                                                                                                     |
| The transcript view   | Its mounted range of rows, whether it follows the end, and which rows are open.                                                                                                                                                                                                                                      |

The rules behind the interface live in plain modules beside the components that
render them, such as `sidebar.ts` for the sidebar's groups, order, and marks,
`transcript.ts` for the transcript's rows, and `files.ts` for the file tree,
where unit tests reach them.

## Routes

The URL's hash names the route, each segment URI-encoded:

| Hash                          | Shows                                  |
| ----------------------------- | -------------------------------------- |
| empty                         | No session                             |
| `#new/<id>`                   | A new-session draft, local to the page |
| `#<session>`                  | The session's chat                     |
| `#<session>/files`            | Its files                              |
| `#<session>/files/<path>`     | A file in its directory                |
| `#<session>/image/<image-id>` | An image from its transcript           |

Every route has a parent: a file's is the session's files, and Files' and an
image's is the chat. On the phone, opening a level pushes a history entry, so
Back returns to the level it was opened from. A local Markdown link in a
transcript opens a file directly from the chat when its path, resolved from the
author's directory, lies inside the viewing session's directory. A link in a
rendered Markdown file resolves from the file's folder. On Back, a level reached
by a typed URL or opened in a new tab replaces its entry with the parent's. On
the desktop, selection replaces the entry, and selecting a session reopens the
file or transcript image it had open when it was left. A URL change takes the
page straight to the level it names.

Archiving or deleting the selected session deselects it, including its file
view. Archived sessions retain their chat and transcript images but cannot open
Files, since archiving can remove their directory. A file link to an archived
session opens its chat instead.

## Layouts

The client has a desktop layout, with a sidebar, the detail, a pane for an open
file, and an inspector for files, and a phone layout, a stack of levels. The
viewport's width picks one, at a breakpoint `src/layout.ts` holds, so the first
render picks its layout without waiting for the stylesheet to apply. The page is
marked with `data-layout`, under which the tokens whose phone values differ are
overridden, so a shared component reads one token in either layout.

The phone's level is the route's depth, with no state of its own. It renders
every level on the route's parent chain and shows only the deepest, so a level
keeps its scroll and state under the ones above it. In a Safari tab, the session
level keeps its full height and Safari scrolls the page with the keyboard's own
animation. In the standalone Home Screen app, the session fits the visual
viewport so the composer stays at the keyboard's edge instead of following the
focused field's native scroll. Centered dialogs follow the visual viewport's
insets and the safe area, so a prompt stays above the keyboard.

Transcript images share the file preview: a pane beside the chat on desktop and
a separate level on the phone. PhotoSwipe keeps zoom and pan inside the preview
so the surrounding controls remain usable at normal scale.

## Decisions

### State

- **One store, read through selectors.** The store is a module singleton with
  immutable state, replaced on each change with unchanged parts kept by
  reference. Components read it through `useOx(select)`, built on
  `useSyncExternalStore`, and a selector returns a held value or a primitive. A
  component re-renders only when what it reads changes; React context would
  re-render every consumer, and selectors are all a state library would add.
- **Follow-ups are selected-session readings.** The daemon's ordered list
  replaces the previous one on load or notification; it is neither transcript
  history nor a browser draft. A row editor holds only its unsubmitted changes,
  independently of the message box.
- **A waiting request takes the box's place.** Only the answer moves the request
  forward. The unsent draft stays in the store so the same box, with its text
  and images, returns after the request.
- **The transcript renders apart from the shell.** `App` subscribes to the
  shell's state, not the transcript, and the transcript and composer are
  siblings, so streaming renders neither the shell nor the composer, and typing
  does not render the transcript.
- **Only the latest reply settles.** Each read the store holds, the selected
  session's load, the file tree, a file preview, and Settings' key state,
  accepts only the reply to its outstanding request and keeps the previous
  reading until the new one settles. A reply to a request the reader has moved
  on from, or that a reconnect superseded, is dropped.
- **`oxd` decides what happened.** A sent prompt, an answered approval, and a
  new session appear only when `oxd` reports them. The store holds one in-flight
  request per session and restores the prompt when `oxd` refuses it.
- **Unsent prompts survive a reload.** The page saves unsent prompts and drafts
  in the browser, as [Files and storage](../storage.md#browser-storage)
  describes, and restores them for review, never sending them on its own.

### Connection

- **One source of retries.** `connection.ts` alone reopens the stream: when it
  fails, the client closes it so the browser does not retry, fails the calls
  awaiting replies, and reopens it after as long as the link has been down, from
  one second up to thirty, for as long as the page is open. A first connection
  that fails offers a reload at once.
- **A page coming to the front gets a new stream.** iOS can suspend a page and
  leave a stream that looks open but is dead, so returning to a hidden page
  replaces it, and the new connection reloads what shows.
- **A reconnect keeps the page mounted.** The link only shows or hides a
  floating **Connecting…** capsule, so every level keeps its scroll and state.
- **Lines apply in batches.** The client applies `oxd`'s lines once per
  animation frame, or on a timer while the page is hidden, notifying subscribers
  once per batch, since applying each line alone doubles the main thread's work
  on a fast stream. A batch ends at a response, so its callbacks see every
  update before it and none after, as the snapshot rules of
  [`workspace/list`](protocol.md#workspacelist) and
  [`session/get`](protocol.md#sessionget) require.

### Transcript

- **History projects into rows.** `transcript.ts` turns `session/get`'s history
  and live updates into rows, with at most one growing reply or reasoning run at
  the end. A row keeps its key as its call changes state and as a queued input
  is taken, so open disclosures stay open.
- **The transcript mounts a window of rows.** It mounts the newest rows, the
  live tail, and every queued input, and adds older rows as the reader nears the
  top. Mounting every row of a long session makes opening it slow.
- **The transcript is busy until added rows are drawn.** It sets `aria-busy`
  from the render that mounts older rows until a frame has drawn them, because a
  keyboard scroll that arrives before that frame can stop at the old top. Tests
  wait for it to clear before scrolling again.
- **The scroller is a reversed column.** Its scroll origin is the bottom, so
  rows mounted or resized above the reader leave the visible rows in place,
  including during momentum scrolling, with no scroll anchoring or scroll
  writes.
- **The view follows the end until the reader leaves it.** Near the end it
  follows new rows; away from it, it holds the reader's passage and offers a
  button back.
- **A growing reply parses only its open end.** Complete blocks of a streaming
  reply are kept, and a finished reply renders once as one document, so its
  reference links resolve. Markdown-it renders Markdown and Highlight.js
  highlights code synchronously, which is cheaper than coordinating asynchronous
  highlighting of a changing fence.

### Pickers

- **Session settings and readings use one picker per layout.** A desktop popover
  stays beside the control it explains; a phone sheet gives the same content
  room for touch and keeps it above the keyboard.

### Sidebar and lists

- **Lists render every row.** The sidebar and the file tree mount every row,
  memoized so one session's update re-renders its row alone. Only the transcript
  mounts a window.
- **Row ages share one clock.** `App` owns a minute clock and passes the time to
  each row.

### Notifications

- **Unread follows what the page shows.** The selected session is marked read
  only while the page is visible and focused and its load has answered.
- **Notices mirror the sidebar's marks.** While the page is hidden, a turn
  ending unread or a session waiting on the user posts a browser notification,
  one per session and kind, withdrawn when the sidebar's mark would clear.
  Browsers offer notifications only in a secure context, so they show on the Mac
  at `localhost`, not over the tailnet.

### Menus and dialogs

- **The store holds the open dialog**, so a failed action can show its message
  after the component that started it has gone. Menus and dialogs are the
  browser's own popovers and modal `<dialog>`s.

### Styling

- **Each component styles itself.** A component's CSS module sits beside it and
  reads only the design tokens `AGENTS.md` requires; `src/base.css` holds the
  element rules every page shares.
