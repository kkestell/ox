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

### Regenerating screenshots

Run `make screenshots` only when captures need updating—do not regenerate
screenshots for prose-only edits:

```sh
make screenshots                       # capture all scenes in docs/screenshots/
make screenshots ONLY="hero approval"  # capture selected scenes
make screenshots PLATFORM=mac          # capture Mac scenes only
make screenshots PLATFORM=ios          # capture iPhone scenes only
```

Use `scripts/screenshots.py serve <scene>` to launch the stand-in `oxd` and
inspect a scene interactively in `Ox.app` or the iPhone Simulator.

### How the capture harness works

[`scripts/screenshots.py`](../../scripts/screenshots.py) runs a Python stand-in
`oxd` serving declarative scene definitions from `docs/screenshots/*.json`
(inheriting shared defaults from `docs/screenshots/_base.json`):

- **Zero screenshot hooks in `Ox.app`:** the stand-in `oxd` answers Ox's real
  JSON-RPC methods (`workspace/list`, `workspace/get`, `harness/list`,
  `skill/list`, `iphone/pairing`, `openrouter/get`, `session/get`,
  `session/image`, `session/list_folder`, `session/list_changes`,
  `session/read_file`). A scene's `images` are drawn by ImageMagick, and its
  `drafts` are written where Ox.app keeps new-session drafts: beside the
  stand-in socket on the Mac, and in the app's container in the Simulator.
- **Mac captures:** copies `apple/build/Ox.app` under an isolated bundle ID
  (`com.kkestell.ox.screenshot`) so installed `Ox.app` defaults are never
  touched. Launches Light (`-NSRequiresAquaSystemAppearance YES`) and Dark
  (`-NSRequiresAquaSystemAppearance NO -AppleInterfaceStyle Dark`) themes, runs
  optional UI actions through [`scripts/ax.swift`](../../scripts/ax.swift)
  (Accessibility + `CGEvent`), and captures the native window with rounded
  corners and drop shadow via `screencapture -x -l<wid>`.
- **iPhone captures:** uses [`cmd/pairfront`](../../cmd/pairfront/main.go) and a
  disposable iPhone Simulator from
  [`scripts/iphone.py`](../../scripts/iphone.py) (or `SIMULATOR=<udid>`), sets
  the 9:41 status bar, waits for the stand-in `oxd` to serve `workspace/list`
  and `session/get`, and captures Light and Dark appearances.

### Capture requirements

- Run captures on a Retina Mac with Screen Recording and Accessibility
  permissions granted to your terminal.
- Keep the Mac capture window unobstructed while `make screenshots` runs.
- Visually open and inspect every newly generated PNG (theme, toolbar layout,
  truncation, shadows, and content) before committing.

## Comparing the web client with Ox.app

[`scripts/compare.py`](../../scripts/compare.py) sets the web client beside
Ox.app, scene by scene, using the same scenes and stand-in `oxd`. Scenes named
`parity-*` cover the states of Ox.app's interface that the documentation scenes
leave out.

Ox.app's captures are references, captured once per Ox.app source into
`~/.cache/ox/compare/<tree>/<scene>/<platform>-<scheme>.png`, where `<tree>` is
the Git tree of `apple/` at `HEAD`. Every checkout reads the same cache:

```sh
make compare-references                # every scene, Mac and iPhone
make compare-references PLATFORM=ios   # iPhone only; leaves the pointer alone
make compare-references ONLY="hero"    # selected scenes
```

The Mac capture drives the screen, pointer, and keyboard. A reference records
its scene's digest, so a scene whose definition changes needs its references
captured again; `web_*` fields are left out of the digest.

`make compare` captures the web client headless and writes the comparison images
under `.state/compare/<scene>/`, printing their paths:

```sh
make compare                                     # every scene, desktop and phone
make compare ONLY="parity-tools" PLATFORM=phone  # selected scenes and platform
```

It builds the web client and `ox`, serves each scene through `ox -socket` on the
stand-in `oxd`, and captures it with Playwright from `cmd/ox/web`:

| Web platform | Compared with | Browser  | Viewport                                  | Scale |
| ------------ | ------------- | -------- | ----------------------------------------- | ----- |
| `desktop`    | `mac`         | Chromium | The scene's `window`, 1440×900 by default | 2     |
| `phone`      | `ios`         | WebKit   | The iPhone 17 safe area, 402×778 at y 62  | 3     |

Light and dark come from `prefers-color-scheme`. The page opens at `#<select>`,
or `#<ios_select>` on the phone. A scene's `web_actions` mirror its Mac
`actions` as Playwright steps, each run on the desktop capture:

| Step                            | Does                                                 |
| ------------------------------- | ---------------------------------------------------- |
| `["click", role, name, index?]` | Clicks the element with that ARIA role and name.     |
| `["click-text", text]`          | Clicks the first element with exactly that text.     |
| `["hover", role, name, index?]` | Hovers over the element.                             |
| `["fill", role, name, text]`    | Fills a field.                                       |
| `["type", role, name, text]`    | Clicks the element and types the text.               |
| `["press", keys]`               | Presses keys, such as `Meta+N`.                      |
| `["scroll", points]`            | Scrolls at the window's middle; positive scrolls up. |
| `["attach", image, ...]`        | Attaches the scene's images to the file input.       |
| `["sleep", seconds]`            | Waits.                                               |

A step that fails is reported on stderr, and the capture goes on. For each
scene, platform, and scheme, the comparison writes:

- `<platform>-<scheme>.png`: the reference and the web capture at 1×, labeled,
  stacked on the desktop and side by side on the phone.
- `<platform>-<scheme>-overlay.png`: both at 1× in one image, the reference's
  ink in cyan and the web's in red, dark where they coincide.
- `<platform>-<scheme>-<n>.png`: tiles at 2×, desktop quadrants and phone
  thirds, for reading detail.

Gray fills what a capture does not cover, such as the iPhone status bar.
