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
  JSON-RPC methods (`workspace/list`, `harness/list`, `skill/list`,
  `iphone/pairing`, `openrouter/get`, `session/get`, `session/list_folder`,
  `session/list_changes`, `session/read_file`).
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
