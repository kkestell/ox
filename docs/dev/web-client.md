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
    How to test the client, which AGENTS.md covers, and how to capture it,
    which docs/dev/documentation.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Web client

The React client in `cmd/ox/web/src` shows the daemon’s view of the work. The
browser owns navigation, presentation and input the daemon has not accepted.

## Who owns what

- **Connection:** `connection.ts` owns the stream, outstanding replies and
  connection status; `calls.ts` is the interface for issuing requests. Replies
  separate batches of updates so a snapshot includes exactly the updates that
  precede it.
- **Application state:** `store.ts` holds snapshots, live updates, drafts, file
  data, sidebar choices and dialogs. Views subscribe to the slices they display.
  Menus use popovers and modal actions use dialogs; the store can report a
  failed action even after its originating control disappears.
- **Saved prompts:** `promptStorage.ts` gives each unsent prompt its own entry
  and writes it only when its saved content changes in that page, so edits in
  different tabs do not replace unrelated prompts.
- **Navigation:** `navigation.ts` owns the URL and browser history. The hash
  names the focused tab. `store.ts` holds each session's tab layout so selecting
  a session can restore it. Column widths, scroll positions and disclosures stay
  with the view.
- **Notifications:** `notices.ts` follows the same waiting and unread state as
  the sidebar while the page is hidden. A session is marked read after it loads
  in a visible, focused window.

A disconnect fails outstanding calls. Reconnecting reloads visible data while
keeping the page mounted, so the reader keeps their place. Returning to a hidden
page replaces the stream because iOS can suspend it. A stream that falls silent
past several heartbeats, or whose connection the relay cannot deliver a request
to, is also replaced, since either means it is dead while the browser holds it
open. Only a current request can replace the data shown.

A refused send keeps its [draft](../storage.md#browser-storage). Accepted
follow-ups belong to the daemon, so reloading fetches them rather than sending
them again. Editing a follow-up or answering a request temporarily takes over
the composer; the original draft and its attachments stay intact.

## Routes and layouts

| Hash (segments are URI-encoded) | View                         |
| ------------------------------- | ---------------------------- |
| Empty                           | Session list or no selection |
| `#new/<id>`                     | Local draft                  |
| `#<session>`                    | Chat                         |
| `#<session>/files`              | File tree                    |
| `#<session>/files/<path>`       | File preview                 |
| `#<session>/image/<image-id>`   | Transcript image             |
| `#<session>/processes`          | Processes                    |

A file preview's `<path>` is relative to the session's directory or absolute in
another checkout.

On desktop, `tabs.ts` arranges chat, files and transcript images in panes and
splits. A file or image route selects its tab or opens it as the session's
preview. Panes stay mounted across splits and inactive tabs stay mounted in
their pane so the transcript, composer and files keep their place. Only visible
tabs refresh. Selecting a session replaces the history entry. The file tree and
process inventory share an inspector so opening one replaces the other without
adding a column. Each session keeps its own inspector choice and width.

Phone uses the same routes as successive screens: opening a view adds a history
entry and keeps its ancestors mounted for Back. A direct link has no preceding
screen, so Back leads to the enclosing view: file to tree, tree, image, or
Processes to chat, and chat to list. Opening a screen and the Back button slide
the whole page in a view transition. Safari's back swipe pops history without
the client, so its own animation plays alone.

In both Safari tabs and the Home Screen app, the browser moves the chat with the
keyboard. The client uses the visible viewport to place overlays or limit
content height, so it does not compete with the keyboard animation. Once no
field holds the keyboard, the client scrolls the page back to the top: iOS can
leave it scrolled, and then taps miss the fixed controls they land on. Desktop
pickers open beside their controls; phone pickers use sheets so they remain
reachable above the keyboard. See the
[interface reference](../interface.md#layout) for the controls in each layout.

## Transcript and lists

History and live updates produce the same rows. A queued message keeps its
identity when taken, as does a tool call when it finishes, so disclosures stay
open. The transcript and composer subscribe independently so streaming does not
redraw the editor.

The transcript mounts recent output and adds older rows as the reader approaches
them. Scrolling is anchored at the bottom so adding history above leaves the
visible passage in place. New output is followed only near the end. The sidebar
and file tree render their full lists; changing one session can redraw just its
sidebar row. Both the sidebar's process mark and the header badge use the
listing's unfinished process start times so they agree without fetching each
session's process inventory. The sidebar and header menus use the listing's
state and pending settings for the whole family so that Archive accounts for
sessions the user has not opened.

## Markdown and previews

A streaming reply reparses only its unfinished end. Once complete it renders as
one document, so reference links resolve across blocks. Transcript Markdown
treats HTML as text; Markdown files allow sanitized document markup.

File links resolve from the author's directory or the rendered file's folder.
The transcript also recognizes local `file:` URLs and bare absolute paths in
prose with at least two path segments, outside code and existing links. Links
keep the same viewing session; the listing supplies the
[checkout scope](protocol.md#sessionread_file) so out-of-scope references stay
as text. `oxd` enforces that boundary for previews and file images. A heading
link scrolls within its document without navigating. Archived transcripts retain
their attached images but have no file links.
