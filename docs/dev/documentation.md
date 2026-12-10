---
covers: >-
  Scenes, the stand-in `oxd`, capturing the web client's screenshots, checking
  the phone layout in the iOS Simulator, and the web client's performance
  checks.
does_not_belong:
  - >-
    Measured results, calibration runs, and figures from any one machine or
    run.
  - >-
    Performance budget values, which cmd/ox/web/bench/report.ts holds.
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
states of the interface the other scenes leave out.

A scene's `images`, and the images in a session's `directories`, are drawn by
ImageMagick from the specification the scene gives. A session's `directories`
map paths to text in `file_contents`, to a refusal in `file_errors`, or to an
image in `file_images`; an image with `corrupt: true` is served broken, for the
browser's decode failure.

## The stand-in `oxd`

[`scripts/screenshots.py`](../../scripts/screenshots.py) serves a scene as a
stand-in `oxd` on a Unix socket, answering the methods the web client calls from
the scene's data. To open a scene in a browser, serve it and run the relay
command it prints:

```sh
scripts/screenshots.py serve parity-messages
```

The stand-in runs no harness, so a prompt fails with "the stand-in oxd runs no
harness", except in a session with `accept_prompts: true`, which queues one
prompt and shows it working until interrupted. Tests send any notification `oxd`
would send with `stand-in/notify`, `{ method, params }`, and the stand-in keeps
the state it changes for later calls. Accepting sessions also accept follow-up
queue, edit, and remove requests. To simulate handoff, replace the list with
`session/follow_ups`, then send the corresponding prompt updates; the stand-in
does not schedule turns. Stop and send clears obsolete inputs and leaves the
replacement queued and the session paused. Inject the old result and process
updates independently. Injecting the replacement's `prompt` resumes the session
and takes the input; plain Stop before that discards it.

The web client's Playwright tests in `cmd/ox/web/tests` use the stand-in the
same way: each writes a scene of its own onto `_base.json`, serves it, and opens
the client through `ox`.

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
serves each scene, and captures it with Playwright. A scene's `platforms` lists
the platforms it is captured on, `desktop` by default:

| Platform  | Browser  | Viewport                                  | Scale |
| --------- | -------- | ----------------------------------------- | ----- |
| `desktop` | Chromium | The scene's `window`, 1440×900 by default | 2     |
| `phone`   | WebKit   | 402×778                                   | 3     |

The page opens at `#<select>`, with the scene's `drafts` in its local storage.
`desktop_actions` and `phone_actions` then bring it to the state to capture,
each step waiting until the stand-in has answered the requests it set off.
Indices are zero-based and default to zero:

| Step                            | Does                                                    |
| ------------------------------- | ------------------------------------------------------- |
| `["click", role, name, index?]` | Clicks by exact ARIA role and name.                     |
| `["click-text", text]`          | Clicks the first exact text match.                      |
| `["context-menu", role, name]`  | Dispatches a context-menu event.                        |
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

## Checking performance budgets

`make profile-web` checks the production web client against its interaction
budgets on the Mac, in Playwright's headless Chromium and then in installed
Safari through `safaridriver`. Before running it, turn on Safari's Settings →
Developer → Allow remote automation, and keep the Mac awake, otherwise idle, and
the Safari window visible.

It drives the client through `ox` against the stand-in, at a desktop viewport,
three times in each browser for each interaction:

| Scenario | Interaction                                                          |
| -------- | -------------------------------------------------------------------- |
| Session  | Open a 1,000-turn session from a short chat.                         |
| Stream   | Follow a reply streamed as 240 Markdown fragments at 40 a second.    |
| Scroll   | Scroll up through the long history until an unmounted passage shows. |
| Sidebar  | Show 1,000 parked sessions in Workspaces from an empty Active.       |
| Files    | Expand a folder with 1,000 files.                                    |

Chromium measures the main thread's CPU time, per interaction or per fragment
and scroll step; Safari measures time to the content's second frame, and the
95th-percentile frame interval while streaming and scrolling. A sample counts
only when it reaches the content it waits for. In Safari, an empty page must
also keep a steady frame rate before and after each sample, or the machine is
too busy to measure.

The command fails when a median of three samples is over its budget, or a sample
is invalid. The budgets, in
[`cmd/ox/web/bench/report.ts`](../../cmd/ox/web/bench/report.ts), sit a margin
above the medians measured on the reference Mac, an M4 Max, so they catch
regressions on that machine rather than state targets for users. Each run
replaces `.state/web-profile/` with every sample and its verdict, or a failure's
diagnostics.

## Profiling long transcripts

`make profile-transcript` measures how the client streams a long reply at the
end of a 1,000-turn transcript, in Chromium and Playwright's WebKit, each in the
production build and in a React profiling build that records the duration of
each commit. It sets no budget: it records frame intervals, long tasks, and
Chromium's CPU counters as evidence for diagnosis. Each run replaces
`.state/transcript-profile/` with each pass's `result.json` and a screenshot, or
a failure's diagnostics and trace.
