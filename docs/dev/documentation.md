---
covers: >-
  Serving disposable Ox scenes, capturing the web client's screenshots,
  comparing them with the base, the Playwright fixture, and checking the phone
  layout in the iOS Simulator.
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

A capture is the same, pixel for pixel, every time it runs on one machine.
Scenes count their ages back from a fixed time at which the page's clock stands,
each scene lives at a fixed path for its platform and scheme under
`/tmp/ox-capture/`, and the pairing code comes from a fixed pairing. A capture
runs one scene per processor at a time, and captures on one machine take turns.

## Comparing with the base

To see which scenes a change affects, run:

```sh
make screenshot-diff
```

It captures the scenes at the merge base of `origin/dev` and in the checkout,
uncommitted changes included, and lists each image that changed, was added, or
was removed. `BASE` names another base; `ONLY` and `PLATFORM` narrow the scenes
as for `make screenshots`. `.state/screenshot-diff/` holds the before, after,
and difference images of each change, and `comment.md`, which shows them.

On each pull request into `dev` that changes more than Markdown, the Screenshots
workflow runs the same comparison on macOS and replaces its comment on the pull
request with `comment.md`. The workflow's artifact holds every image. The
comment's attachments upload with the `SCREENSHOTS_TOKEN` secret, a fine-grained
token with read and write access to the repository's contents and pull requests.

## Scenes

A JSON file in `docs/screenshots/` describes what the reader should see. Start
from a scene with similar data. Set `base` to a filename in the same directory,
such as `_base.json` or `parity-working.json`. A scene inherits its base's own
base too. `histories`, `approvals`, `images`, `session_overrides`, and
`directories` merge nested objects by key. Lists and all other fields replace
the inherited value, so supply the whole action sequence when changing one step.

Seed the workspace, sessions, history and any pending requests, files, images or
drafts needed for the view. `select` sets the opening URL hash. A session's
`ago` sets its creation time in minutes before capture; `history_ago` sets the
start of its transcript when different. A child can set `name` separately from
its sidebar `label`.

For a file preview, supply `file_contents`, `file_images`, or `file_errors` in
that session's `directories` entry. Images are drawn from their specifications;
`corrupt: true` exercises an image decode failure. The scene's Git branches and
changed files exist on disk, and Ox counts the lines in those files.

`platforms` selects `desktop` (Chromium, the default) or `phone` (mobile
WebKit), or both. Desktop uses the scene's `window` or 1440×900 at 2× scale;
phone uses 402×778 at 3×. `desktop_actions` and `phone_actions` reach the state
to capture. Each action waits for the resulting requests before the next:

| Step                                                          | Effect                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------- |
| `["click", role, name, index?]`                               | Click the exact role and accessible name.                           |
| `["click-text", text]`                                        | Click the first exact text match.                                   |
| `["context-menu", role, name]`                                | Right-click the control.                                            |
| `["type", role, name, text]` or `["type-label", label, text]` | Focus the field and type, using Shift+Enter for line breaks.        |
| `["scroll", points]`                                          | Scroll the area at the center of the viewport; positive scrolls up. |
| `["attach", image, ...]`                                      | Attach the named scene images.                                      |
| `["disconnect"]`                                              | Fails the event stream from here on and reopens it.                 |
| `["wait", role, name]` or `["wait-text", text]`               | Wait for the control or exact text to appear.                       |

`desktop_capture` or `phone_capture` selects one element by `[role, name,
index?]` instead of capturing the viewport. Indices start at zero and default to
the first match. A failed step or uncaught page error fails the capture.

## Serving a scene

[`scripts/scene.py`](../../scripts/scene.py) starts Ox's Go server on a private
Unix socket. Each instance has a disposable database, workspaces, worktrees,
skills, pairing, and in-memory key. A scripted fake harness supplies the example
turns; no model runs. To open a scene in a browser, serve it and run the relay
command it prints:

```sh
python3 scripts/scene.py serve parity-messages
```

Leave that terminal open: Ctrl-C or EOF stops the scene and removes its data. In
a second terminal, run the command after `relay:`. Append the `page:` hash, when
printed, to the HTTP address the relay prints. Serving seeds the server data.
Only the capture runner loads `drafts` into browser storage and performs the
scene's actions. To reproduce a capture in a browser, enter the drafts and
perform the platform's actions yourself. Stop the relay with Ctrl-C when
finished.

## Browser tests

The Playwright tests in `cmd/ox/web/tests` build the scene server and relay once
per suite. Each test starts its own instance of both, with the base catalog, no
workspaces, and whatever data the case specifies. A second client can send RPCs
to the same socket as the relay. Cases that need control over native Claude
input receipts or approval requests supply a local scripted executable instead
of running a model.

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
