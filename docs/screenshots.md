# Capture the Ox web app

From the repository root, install Playwright's headless Chromium once (and again
when the Playwright version changes):

```sh
make web-deps
(cd web && bun run playwright install --only-shell chromium)
```

Then run:

```sh
make screenshots
```

The command prints each image path. By default it writes numbered, 1440 × 900
PNGs to `target/screenshots/light/` and `target/screenshots/dark/`. Set
`SCREENSHOTS_DIR=/path/to/gallery` to write elsewhere. Re-running overwrites
images with the same names.

The gallery covers connection and workspace states, errors, drafts, transcripts,
tool calls, interruption, pending steers and queued prompts, the Processes panel, approvals,
moved, unread and archived sessions, parent/child conversations, settings,
the model picker, the skill menu, search, find, Git changes, and files in tabs and splits. It
captures selected desktop states, not every combination of menus and panels. It
does not compare the images to golden files.

The driver launches a private daemon and an actual browser with temporary
workspaces and the scripted agents from the daemon tests.
It doesn't need a running Ox instance, a real agent, or API keys. Edit the
scenario in [`web/test/screenshots.ts`](../web/test/screenshots.ts) to extend
coverage.
