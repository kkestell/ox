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
    How to test the client, which AGENTS.md covers, how to capture it, which
    docs/dev/documentation.md covers, and how to profile it, which
    docs/dev/web-performance.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Web client

The React client in `cmd/ox/web/src` shows the daemon's view of the work. The
browser owns where the reader is, what they have typed, and how the page
presents the session. Vite builds the app that the
[relay](architecture.md#web-relay) serves.

## Who owns what

| Owner                          | Responsibility                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection.ts` and `calls.ts` | The connection owns its stream, outstanding replies, and connection status. Calls are issued through one module.                                                                                   |
| `store.ts`                     | Session and workspace snapshots, live updates, drafts, file data, sidebar choices, and the open dialog. Components subscribe to the slice they display so a change need not redraw the whole page. |
| `navigation.ts`                | The URL, browser history, and which preview to reopen when returning to a desktop session.                                                                                                         |
| Layout and transcript views    | Column widths, disclosure state, visible rows, and scroll position stay with the mounted view.                                                                                                     |
| `notices.ts`                   | Browser notifications while the page is hidden. They track the same unread and waiting marks the sidebar displays.                                                                                 |

Rules for sidebar groups, file status, and transcript rows live beside the
components that display them. Components share base styles and keep their own
styles in adjacent CSS modules. Menus use popovers and modal dialogs use the
browser's dialog element; the store can show an action's error even after the
originating control disappears.

## Routes

The URL hash identifies a view; each path segment is URI-encoded.

| Hash                          | View                |
| ----------------------------- | ------------------- |
| Empty                         | No session selected |
| `#new/<id>`                   | Local draft         |
| `#<session>`                  | Chat                |
| `#<session>/files`            | File tree           |
| `#<session>/files/<path>`     | File preview        |
| `#<session>/image/<image-id>` | Transcript image    |
| `#<session>/processes`        | Processes           |

On a phone, opening a view adds a history entry, so Back returns to the view it
opened from. A direct URL has no such entry: Back takes a file to its tree, a
tree, transcript image, or Processes screen to its chat, and a chat to the
session list. Desktop selection replaces the current entry.

File links resolve in the author's directory or the rendered file's folder,
within the viewing session's directory. A heading link scrolls within its own
Markdown document; it leaves the route alone. Archived sessions can show their
transcripts and images, but file links cannot depend on a working copy that
archive may have removed.

## Layouts

Desktop and phone share routes and session state. Desktop arranges the sidebar,
chat, preview, and inspector as columns. The inspector shows either the file
tree or process inventory, so opening one replaces the other rather than
narrowing the chat with another column. Each session keeps its own inspector
choice, preview, and widths. Phone shows the deepest level of the route and
keeps its ancestors mounted so Back restores their scroll and state. Viewport
width chooses the layout on the first render.

In both Safari tabs and the Home Screen app, the browser owns the chat's
movement during the keyboard animation, letting its header slide out of view
without jumping. Visual viewport measurements only place overlays or cap content
height: moving the chat in response to those measurements competes with the
browser's animation. The phone layout omits home-indicator clearance while an
editable field has focus, without measuring the keyboard. Home-indicator
clearance in viewport-fitted overlays accounts for panning and resizing, so it
does not reserve space above the keyboard. Files and transcript images share the
preview, with zoom and pan confined to the image. Session settings and readings
open beside their control on desktop and in a sheet above the keyboard on phone.
Queued messages, attachments, command choices, and request details share a stack
of cards behind the active input or answer controls. The settings strip uses a
compact model control on phone rather than measuring text and dropping readings.

## Connection and state

The daemon confirms session creation, sends, and approval answers. The store
keeps a refused prompt for its author;
[browser storage](../storage.md#browser-storage) preserves unsent drafts across
reloads. Editable follow-ups belong to the daemon, so a reload reads the current
list rather than resending a browser copy. The composer edits either a draft or
a queued message, keeping the draft intact while a queue edit is open. A waiting
request takes the message box's place because only the answer moves the request
forward. The store keeps the draft and its images until the box returns.

Only the current request can replace a reading in the store. After a disconnect
the client fails outstanding calls, opens a fresh stream, and reloads what is
visible. Returning to a hidden page also replaces the stream, since iOS may have
suspended it. The page stays mounted through reconnection to preserve the
reader's place.

The connection batches updates for rendering but ends a batch at a reply. A
snapshot thus sees all preceding updates and none that should be applied on top
of it. A session is marked read only after its load succeeds while the page is
visible and focused.

## Transcript and lists

The transcript and composer subscribe independently: streaming a reply does not
redraw the editor. History and live updates produce the same rows. Each row
keeps its identity from a queued message to uptake or a tool call to completion,
preserving its open disclosures.

The transcript mounts its tail, queued inputs, and older history as the reader
approaches it. The bottom is the scroll origin so extending the history above
the reader leaves the visible passage in place. The view follows new output only
while the reader stays near the end. The sidebar and file tree render their full
lists; an update to one session can redraw its row alone.

A growing Markdown reply reparses only its unfinished end. A finished reply
renders as one document so reference links resolve across blocks. Markdown-it
renders the text and Highlight.js highlights code.

Only Markdown files admit raw HTML. DOMPurify restricts it to document markup
before it enters the page; transcript Markdown treats HTML as text. The file
viewer reads relative images through the daemon, not the browser’s network, so
the session directory bounds access and only the picture for the current color
scheme needs to load.
