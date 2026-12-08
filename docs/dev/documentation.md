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
`openrouter/clear`, `session/get`, `session/image`, `session/list_folder`,
`session/list_changes`, `session/read_file`, `session/mark_read`,
`session/configure`, `session/send`). A scene's `images` are drawn by
ImageMagick. To open a scene in a browser, serve it and run the relay command it
prints:

```sh
scripts/screenshots.py serve parity-messages
```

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
index?]` rather than the full viewport. A failed action, uncaught page error,
missing reference, or capture whose size differs from its reference makes the
comparison exit nonzero; a page that makes no request to `oxd` stops it at the
first scene. For each captured scene, platform, and scheme, it writes:

- `<platform>-<scheme>.png`: the reference and the web capture at 1×, labeled,
  stacked on the desktop and side by side on the phone.
- `<platform>-<scheme>-overlay.png`: both at 1× in one image, the reference's
  ink in cyan and the web's in red, dark where they coincide.
- `<platform>-<scheme>-<n>.png`: tiles at 2×, desktop quadrants and phone
  thirds, for reading detail.

Gray fills what one capture covers and the other does not.
