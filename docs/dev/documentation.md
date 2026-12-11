---
covers: >-
  Serving disposable Ox scenes, capturing the web client's screenshots, the
  Playwright fixture, and checking the phone layout in the iOS Simulator.
does_not_belong:
  - >-
    The web client's design, which docs/dev/web-client.md covers.
  - >-
    The list of make targets, which CONTRIBUTING.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Scenes and screenshots

## Scenes

A scene, `docs/screenshots/<name>.json`, declares the data the web client shows:
workspaces, sessions with their transcripts, approvals, files, and images,
drafts, and skills. Each scene inherits shared defaults from
`docs/screenshots/_base.json` through `base`. Scenes named `parity-*` cover the
states of the interface the other scenes leave out. A session's `ago` sets its
creation time in minutes before the capture; `history_ago` sets the start of its
transcript when different. A child may set its short `name` separately from its
sidebar `label`.

A scene's `images`, and the images in a session's `directories`, are drawn by
ImageMagick from the specification the scene gives. A session's `directories`
map paths to text in `file_contents`, to binary files in `file_errors`, or to
images in `file_images`. An image with `corrupt: true` has only a PNG header,
for the browser's decode failure. The scene's Git branches and changed files
exist on disk; Ox counts the lines in those files.

## Serving a scene

[`scripts/scene.py`](../../scripts/scene.py) starts Ox's Go server on a private
Unix socket. Each instance has a disposable database, workspaces, worktrees,
skills, pairing, and in-memory key. A scripted fake harness supplies the example
turns; no model runs. To open a scene in a browser, serve it and run the relay
command it prints:

```sh
python3 scripts/scene.py serve parity-messages
```

Open the relay's address with the printed `#<session>` to select the example.
Ctrl-C or EOF stops the scene, reaps its processes, and removes its data.

## Browser tests

The Playwright tests in `cmd/ox/web/tests` build the scene server and relay once
per suite. Each test starts its own instance of both, with the base catalog, no
workspaces, and whatever data the case specifies. A second client can send RPCs
to the same socket as the relay. Cases that need control over native Claude
input receipts or approval requests supply a local scripted executable instead
of running a model.

## Capturing the web client

`make screenshots` captures the web client in each scene, light and dark, into
`.state/screenshots/<scene>/<platform>-<scheme>.png`, and prints the paths:

```sh
make screenshots                                     # every scene, desktop and phone
make screenshots ONLY="parity-tools" PLATFORM=phone  # selected scenes and platform
```

A scene with `docs` set illustrates the README or a guide. Its captures are
copied directly to `docs/images/<scene>-<platform>-<scheme>.png`, which the
documents embed with `<picture>`: a `<source media="(prefers-color-scheme:
dark)">` for the dark capture and an `<img>` with alt text for the light one.

[`scripts/capture.py`](../../scripts/capture.py) builds the web client and `ox`,
builds the scene server once, and gives each platform and theme a fresh scene
and browser context. A scene's `platforms` lists the platforms it is captured
on, `desktop` by default:

| Platform  | Browser  | Viewport                                  | Scale |
| --------- | -------- | ----------------------------------------- | ----- |
| `desktop` | Chromium | The scene's `window`, 1440×900 by default | 2     |
| `phone`   | WebKit   | 402×778                                   | 3     |

The page opens at `#<select>`, with the scene's `drafts` in its local storage.
`desktop_actions` and `phone_actions` then bring it to the state to capture,
after the page receives the workspace and harness lists and its selected
session. Capture waits for each action's RPC replies and for images, fonts, and
paint before taking the screenshot. Indices are zero-based and default to zero:

| Step                            | Does                                                    |
| ------------------------------- | ------------------------------------------------------- |
| `["click", role, name, index?]` | Clicks by exact ARIA role and name.                     |
| `["click-text", text]`          | Clicks the first exact text match.                      |
| `["context-menu", role, name]`  | Right-clicks the named control.                         |
| `["type", role, name, text]`    | Clicks and types, using Shift+Enter for line breaks.    |
| `["type-label", name, text]`    | Clicks and types into a field found by its exact label. |
| `["scroll", points]`            | Scrolls at the window's middle; positive scrolls up.    |
| `["attach", image, ...]`        | Attaches the scene's images to the file input.          |
| `["disconnect"]`                | Fails the event stream from here on and reopens it.     |
| `["wait", role, name]`          | Waits for an element.                                   |
| `["wait-text", text]`           | Waits for an exact text match.                          |

`desktop_capture` and `phone_capture` capture one element, by `[role, name,
index?]`, instead of the viewport. A failed step or an uncaught page error fails
the capture.

## Checking the phone layout in the iOS Simulator

Safari in the shared iOS Simulator named `Ox` is driven from the command line.
[AXe](https://github.com/cameroncooke/AXe) sends its taps:

```sh
brew install cameroncooke/axe/axe
```

Serve a scene and run the relay command it prints, then open the client at the
level to check, by its URL hash:

```sh
UDID=$(xcrun simctl list devices | grep -E '^ +Ox \(' | grep -oE '[0-9A-F-]{36}')
xcrun simctl bootstatus "$UDID" -b
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#<session>"
xcrun simctl io "$UDID" screenshot session-dark.png
axe tap -x <x> -y <y> --udid "$UDID" --tap-style physical
```

`axe tap` takes a point in screen coordinates: a pixel position in the
screenshot divided by the device's scale, 3 on current iPhones. Safari receives
the tap as trusted touch, pointer, and click events.
