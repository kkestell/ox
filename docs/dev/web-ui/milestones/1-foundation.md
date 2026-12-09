# 1. Foundation

The client every other milestone builds into. It ends with the tools, the design
system, and a shell that connects to `oxd`, lays out its columns on the desktop
and its stack on the phone, and renders its empty states.

**Scenes:** `parity-empty`, and the shell around every other scene.

## Tools

These work before any later milestone starts:

- The React client in `cmd/ox/web`, built with Vite, with a make target that
  runs its unit and Playwright tests.
- Vitest for unit tests, and Playwright for tests against a stand-in `oxd`, as
  `AGENTS.md` describes.
- The lint rule on raw colors and lengths.
- `make compare` capturing the client in every scene except the departures in
  `docs/dev/web-ui/reference/README.md`, with `make build-web` rebuilding when
  any file of the client changes.

The `web-modules` tag holds framework-free modules from an earlier client in
`cmd/ox/web/src`, with tests beside them: protocol types, connection, transcript
snapshot, follow, row windowing, sidebar model, Markdown, syntax highlighting,
and others, and a benchmark harness in `cmd/ox/web/bench`. A planner may read
one with `git show` and adapt it or write its own. Nothing in it is a
requirement, and tests are written from the milestone files, never from it.

## Design system

The tokens file and the shared button and icon button components that
`AGENTS.md` describes.

## Connection

- The browser reaches `oxd` through the `ox` relay binary.
- A reload fetches what the sidebar shows and the selected session, nothing
  more.
- While the link is down, "Reconnecting to oxd…" shows at the foot of the
  sidebar on the desktop and as a top inset on the phone. A reconnect never
  moves the header, and keeps scroll position and opened rows.
- A lost connection that can't recover offers a reload.

## Layout and navigation

- The desktop layout applies at desktop widths and the phone layout at phone
  widths, switching near 700px.
- Desktop: sidebar, detail, and files inspector columns. The sidebar and
  inspector resize with a drag handle.
- Phone: a stack of sidebar, then session or draft, then Files, then a file. An
  outside selection jumps straight to the detail. Changing the selected session
  closes any open file.
- The URL names the selected session. Opening a session or draft from the phone
  sidebar, or opening Files or a file, pushes a history entry, so Back returns
  to its parent and Forward reopens it.
- Empty and failure states: "No Session Selected", "Can't Load Session", and
  "Can't Connect to oxd".

## Documentation

`docs/dev/architecture.md` describes the web client in place of the SwiftUI
client it describes now.

## Decisions made during the build

- Each shared component is built with its first real use. Foundation builds the
  button and icon button. The row, menu, and dialog come with
  [the session sidebar](2-sidebar.md), and the disclosure with
  [the transcript](3-transcript.md).
