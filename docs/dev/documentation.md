# Documentation maintenance

User documentation starts in [README.md](../../README.md) and lives in
`docs/*.md` (indexed in [docs/index.md](../index.md)). Architecture, protocol,
shell rules, and harness notes live in `docs/dev/`.

## Structure and writing

Use [Diátaxis](https://diataxis.fr/) to choose each page's purpose:

| Type        | Reader's need                                  | Pages                                                                                                         |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Tutorial    | Learn by completing a safe, concrete exercise. | `getting-started.md`                                                                                          |
| How-to      | Complete a particular task.                    | `installation.md`, `usage.md`, `permissions.md`, `teamwork.md`, `files.md`, `iphone.md`, `troubleshooting.md` |
| Reference   | Look up exact behavior, values, or limits.     | `configuration.md`, `harness-support.md`, `interface.md`, `storage.md`                                        |
| Explanation | Understand concepts and tradeoffs.             | `introduction.md`, `lifecycle.md`                                                                             |

- Give each page one purpose and link to other pages rather than repeating
  facts.
- Write declaratively, as if the right way were known from the start.
- Verify every behavior, keyboard shortcut, path, and error message against the
  code before documenting it.
- Format all Markdown under `docs/` with `make format-docs` (`dprint fmt`). The
  pre-commit hook and CI reject unformatted docs.

## Screenshots

Documentation screenshots live in `docs/images/` as `<scene>-light.png` and
`<scene>-dark.png` pairs (plus `<scene>-ios-light.png` and `-ios-dark.png` for
scenes that also target iPhone). Embed them in guides with `<picture>`:

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/<scene>-dark.png">
  <img alt="Describe what the reader should notice" src="images/<scene>-light.png">
</picture>
```

Regenerate user-guide images with the raw web captures from `make compare`, not
its comparison images or the reference files. For example, the sidebar images
are regenerated with:

```sh
make compare ONLY="iphone-sidebar parity-sidebar-marks parity-sidebar-families"
for scheme in light dark; do
  cp .state/compare/iphone-sidebar/phone-$scheme.web.png docs/images/iphone-sidebar-$scheme.png
  cp .state/compare/parity-sidebar-marks/desktop-$scheme.web.png docs/images/sidebar-$scheme.png
  cp .state/compare/parity-sidebar-families/phone-$scheme.web.png docs/images/sidebar-families-ios-$scheme.png
done
```

During the web rebuild, the `docs` branch holds the draft for the finished
client. Update the guides and regenerate screenshots for each signed-off
milestone against its pushed web client. Retain the remaining guides and images
until their milestones are ready; do not overwrite comparison references.

## Scenes and the stand-in `oxd`

Scenes in `docs/screenshots/*.json` declare synthetic workspaces, sessions,
transcripts, approvals, session directories, images, drafts, and skills, and
inherit shared defaults from `docs/screenshots/_base.json` through `base`.
Scenes named `parity-*` cover the states of the interface that the documentation
scenes leave out.

[`scripts/screenshots.py`](../../scripts/screenshots.py) serves a scene as a
stand-in `oxd` on a Unix socket in a temporary folder. It answers `oxd`'s
JSON-RPC methods (`workspace/list`, `workspace/get`, `harness/list`,
`skill/list`, `iphone/pairing`, `openrouter/get`, `openrouter/set`,
`openrouter/clear`, `session/create`, `session/get`, `session/image`,
`session/list_folder`, `session/list_changes`, `session/read_file`,
`session/mark_read`, `session/configure`, `session/send`, `session/interrupt`,
`session/pin`, `session/unpin`, `session/rename`, `session/archive`,
`session/unarchive`, `session/destroy`, `workspace/create`, `workspace/remove`).
It also answers `stand-in/notify`, `{ method, params }`, which tests use to send
every connection a notification as `oxd` would; the `unread` a `session/unread`
sets, or a `session/read` clears, holds for later calls and listings. Sends
normally fail with "the stand-in oxd runs no harness". Sessions with
`accept_prompts: true` instead accept one queued prompt, publish its assigned
message ID and working state, and preserve a pending approval's state. Interrupt
cancels a queued prompt and ends the simulated turn. The live state and queue
are used by later snapshots and listings, including state and queue changes from
scripted `stand-in/notify` updates. Creation returns the new IDs before
publishing the listed session and its first queued input. Create and send accept
text, image bytes, or both; `session/image` serves each accepted image by its
assigned ID and detected type. A scene's `images` are drawn by ImageMagick. A
session's `directories` entry maps paths to text in `file_contents`, refusal
reasons in `file_errors`, and ImageMagick specifications in `file_images`. A
file image specification with `corrupt: true` returns only its PNG signature for
exercising browser decode failure. To open a scene in a browser, serve it and
run the relay command it prints:

```sh
scripts/screenshots.py serve parity-messages
```

The web client's Playwright tests in `cmd/ox/web/tests` serve the same way, as
`make compare` does: each test writes a scene of its own onto `_base.json`,
serves it through the stand-in `oxd`, and opens the client through `ox`.

## Profiling long transcripts

`make profile-transcript` runs an opt-in Playwright benchmark, separate from the
ordinary test suite. It generates a scene on `_base.json` with 1,000 completed
prompt/reply/tool turns (3,000 finished rows and 5,000 recorded updates). The
existing stand-in `oxd` and real relay deliver the snapshot and then 240 text
fragments at 40 updates/s after a live prompt. The reply contains paragraphs, a
list, and growing TypeScript fences. The page opens at the newest passage in
dark mode without admitting older rows. Each browser and build mode gets a fresh
scene and page; the four passes run serially without retries.

The normal production build supplies frame intervals and browser measurements. A
separate production React profiling build aliases `react-dom/client` to
`react-dom/profiling`; the page observes the renderer's scheduler `Commit`
intervals through `console.timeStamp` without changing the app. The reported
intervals measure the synchronous commit phase, not rendering time or the full
update cost. React emits only positive-duration intervals at the browser's clock
resolution, so their count is not necessarily the number of commits.
Profiling-build frame and browser measurements are not production figures.

The runner records monotonic notification-send timestamps; a page init script
observes the actual SSE arrival timestamps and checks checkpoint paragraphs as
the transcript DOM changes. The measurement starts after the snapshot, prompt,
and fonts settle and ends after the final marker appears and two animation
frames elapse. The production figures include `requestAnimationFrame` intervals
(not GPU paint costs), `PerformanceObserver` long-task count and longest
duration, and Chromium CDP `TaskDuration`, `ScriptDuration`, `LayoutDuration`,
and `RecalcStyleDuration` deltas in milliseconds, per fragment and as a
percentage of elapsed time. Task duration is browser work, not React cost. Where
an API is absent, the report names the reason rather than reporting zero. CDP
and the long-task observer are unavailable in the measured WebKit version.

A sample is valid only if the snapshot contains the expected history, older rows
are not mounted, all 240 acknowledged fragments arrive in order with exact
identity and content, the source rate is within 10% of its target, and at least
four intermediate checkpoints appear before the final fragment arrives. The
runner checks the content and bottom following before and after turn
finalization; page errors, reconnects, or visibility changes invalidate the
sample. A profiling pass with a supported timestamp API must observe commits at
mount and while streaming. There is no timing budget: a slow valid sample is
evidence, not a failed assertion.

The run replaces `.state/transcript-profile/`. Its project-separated folders
contain `result.json` (environment, fixture, raw timestamps, samples, and
summary) and `transcript.png` on success, or `diagnostic.json` and a trace on
failure. Detailed content checks, artifact capture, and finalization are outside
the streaming measurement. Generated scenes and profiling builds are temporary.
Results are machine-specific; see the
[initial profile](web-ui/milestones/3-transcript.md#initial-profile) for the
first measurements.

## Comparing the web client with its references

The web client's visual references are in
`docs/dev/web-ui/reference/<scene>/<platform>-<scheme>.png`.
[`scripts/compare.py`](../../scripts/compare.py) captures the web client in each
scene and writes images that set it beside its references, under
`.state/compare/<scene>/`, printing their paths:

```sh
make compare                                     # every scene, desktop and phone
make compare ONLY="parity-tools" PLATFORM=phone  # selected scenes and platform
```

It builds the web client and `ox`, serves each scene through `ox -socket` on the
stand-in `oxd`, and captures it with Playwright from `cmd/ox/web`, through
[`scripts/webshot.mjs`](../../scripts/webshot.mjs). A scene's `platforms` lists
the platforms it is compared on, `desktop` by default:

| Platform  | Browser  | Viewport                                  | Scale |
| --------- | -------- | ----------------------------------------- | ----- |
| `desktop` | Chromium | The scene's `window`, 1440×900 by default | 2     |
| `phone`   | WebKit   | 402×778                                   | 3     |

Light and dark come from `prefers-color-scheme`. The page opens at `#<select>`.
A scene's `drafts` are written to the page's `localStorage` before it loads.
`desktop_actions` and `phone_actions` then bring the page to the state to
capture. Indices are zero-based and default to zero:

| Step                            | Does                                                 |
| ------------------------------- | ---------------------------------------------------- |
| `["click", role, name, index?]` | Clicks by exact ARIA role and name.                  |
| `["click-text", text]`          | Clicks the first exact text match.                   |
| `["context-menu", role, name]`  | Dispatches a context-menu event.                     |
| `["type", role, name, text]`    | Clicks and types, using Shift+Enter for line breaks. |
| `["scroll", points]`            | Scrolls at the window's middle; positive scrolls up. |
| `["attach", image, ...]`        | Attaches the scene's images to the file input.       |
| `["wait", role, name]`          | Waits for an element.                                |
| `["wait-text", text]`           | Waits for an exact text match.                       |

Each step waits until the stand-in `oxd` has answered the requests it set off.
`desktop_capture` and `phone_capture` capture an element by `[role, name,
index?]` rather than the full viewport. A failed action, uncaught page error, or
missing reference makes the comparison exit nonzero; a page that makes no
request to `oxd` stops it at the first scene. For each captured scene, platform,
and scheme, it writes:

- `<platform>-<scheme>.png`: the reference and the web capture at 1×, labeled,
  stacked on the desktop and side by side on the phone.
- `<platform>-<scheme>-overlay.png`: both at 1× in one image, the reference's
  ink in cyan and the web's in red, dark where they coincide.
- `<platform>-<scheme>-<n>.png`: tiles at 2×, desktop quadrants and phone
  thirds, for reading detail.

Gray fills what one capture covers and the other does not.

## Checking the phone layout in the iOS Simulator

Safari in a booted iOS Simulator is driven from the command line, with no
Simulator window. [AXe](https://github.com/cameroncooke/AXe) sends its taps:

```sh
brew install cameroncooke/axe/axe
```

Serve a scene and run the relay command it prints, then open the client at the
level to check, by its URL hash:

```sh
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl ui "$UDID" appearance dark
xcrun simctl openurl "$UDID" "http://127.0.0.1:<port>/#<session>"
xcrun simctl io "$UDID" screenshot session-dark.png
axe tap -x <x> -y <y> --udid "$UDID" --tap-style physical
```

`axe tap` takes a point in screen coordinates: a pixel position in the
screenshot divided by the device's scale, 3 on current iPhones. Safari receives
the tap as trusted touch, pointer, and click events.
