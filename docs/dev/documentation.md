---
covers: >-
  Scenes, the stand-in `oxd`, capturing the web client's screenshots, checking
  the phone layout in the iOS Simulator.
does_not_belong:
  - >-
    Performance checks and profiling, which docs/dev/web-performance.md covers.
  - >-
    The web client's design, which docs/dev/web-client.md covers.
  - >-
    The list of make targets, which CONTRIBUTING.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Scenes and screenshots

## Capturing the web client

To capture one scene on a phone, run:

```sh
make screenshots ONLY="parity-tools" PLATFORM=phone
```

`make screenshots` captures all scenes on their declared platforms, in light and
dark. It prints the paths. Captures go to
`.state/screenshots/<scene>/<platform>-<scheme>.png`; a scene with `docs` set
also supplies `docs/images/<scene>-<platform>-<scheme>.png` for the guides.
Embed the pair in a `<picture>` with a dark-mode `<source>` and a light `<img>`
with alt text.

## Scenes

A file in `docs/screenshots/` describes what the reader should see. Start from a
scene with similar data; `base` inherits shared values from `_base.json`. Seed
the workspace, sessions, history and any pending requests, files, images or
drafts needed for the view. `select` sets the opening URL hash.

For a file preview, supply the listing in `directories` and the corresponding
`file_contents`, `file_images` or `file_errors` for the session. Scene images
are generated from their specifications; `corrupt: true` exercises an image
decode failure.

`platforms` selects `desktop` (Chromium, the default) or `phone` (mobile
WebKit), or both. `window` sets the desktop viewport. `desktop_actions` and
`phone_actions` reach the state to capture. Each action waits for the resulting
requests before the next:

| Step                                                          | Effect                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| `["click", role, name, index?]`                               | Click the exact role and accessible name.                    |
| `["click-text", text]`                                        | Click the first exact text match.                            |
| `["context-menu", role, name]`                                | Right-click the control.                                     |
| `["type", role, name, text]` or `["type-label", label, text]` | Focus the field and type, using Shift+Enter for line breaks. |
| `["scroll", points]`                                          | Scroll the page under the pointer; positive scrolls up.      |
| `["attach", image, ...]`                                      | Attach the named scene images.                               |
| `["disconnect"]`                                              | Interrupt the event stream and refuse reconnection.          |
| `["wait", role, name]` or `["wait-text", text]`               | Wait for the control or exact text to appear.                |

`desktop_capture` or `phone_capture` selects one element by `[role, name,
index?]` instead of capturing the viewport. Indices start at zero and default to
the first match. A failed step or uncaught page error fails the capture.

## The stand-in `oxd`

To interact with a scene, run the following, then run the relay command it
prints and open the relay’s URL at the printed hash, if any:

```sh
scripts/screenshots.py serve parity-messages
```

The relay connects the real client to a stand-in on a Unix socket. The stand-in
serves the scene without starting a harness. A session with `accept_prompts:
true` can accept prompts and follow-up edits. To advance the conversation, send
`stand-in/notify` with the daemon [notification](protocol.md#session-updates) as
`{method, params}`. A test supplies the events it needs rather than waiting for
a model to take a turn.

## Checking the phone layout in the iOS Simulator

Serve the scene as above. Open it in Safari on the shared `Ox` simulator, using
the relay’s port and the route to check:

```sh
UDID=$(xcrun simctl list devices | grep -E '^ +Ox \(' | grep -oE '[0-9A-F-]{36}')
xcrun simctl bootstatus "$UDID" -b
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#<session>"
xcrun simctl io "$UDID" screenshot session-dark.png
```

For trusted touch events, install [AXe](https://github.com/cameroncooke/AXe)
with `brew install cameroncooke/axe/axe` and use `axe tap -x <x> -y <y> --udid
"$UDID" --tap-style physical`. Coordinates are screen points, not screenshot
pixels.
