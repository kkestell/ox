# Run oxd from its own helper app inside Ox.app

## Goal

After ⌘Q, opening Ox.app again shows no window while its `oxd` runs in the menu
bar ([#315](https://github.com/kkestell/ox/issues/315), finding F1 in
`agents/audits/2026-12-01-sweep.md`). `oxd` runs from `Ox.app/Contents/MacOS`
and becomes an `NSApplication` for its menu bar item, so LaunchServices
registers it under Ox.app's bundle ID, `com.kkestell.ox`. Opening Ox.app then
activates the running `oxd` instead of launching Ox.

When done, `oxd`, `ox-mcp`, and `ur` live in a helper app,
`Ox.app/Contents/Helpers/oxd.app`, with its own bundle ID and `LSUIElement`.
LaunchServices registers the running `oxd` as that helper, and opening Ox.app
launches Ox whether or not its `oxd` runs.

## Related code

- `apple/build.sh` — builds `Ox.app`; copies the executables it is given into
  `Contents/MacOS` and signs them, then the app.
- `apple/Info.plist` — Ox.app's bundle metadata, the model for the helper's.
- `apple/Sources/Ox/OxApp.swift:25` — passes `DaemonLauncher` the path of the
  `oxd` beside Ox's executable.
- `apple/Sources/OxKit/Daemon.swift` — `DaemonLauncher` spawns that path through
  the login shell with `-menu-bar`. Unchanged: it takes any path.
- `cmd/oxd/menubar.go`, `cmd/oxd/dock_darwin.go`, `cmd/oxd/dock_other.go` —
  the menu bar item and `hideFromDock`, which sets the accessory activation
  policy because Ox.app's `Info.plist` would make `oxd` a regular app.
- `cmd/oxd/main.go` `findBeside` — finds `ox-mcp` and `ur` beside `oxd`'s
  executable; the `ox-mcp` path goes into Claude's `--mcp-config` through
  `server.MCP.Forwarder`. Unchanged: the three stay in one directory.
- `Makefile` `install` — builds the executables without `-race`, runs
  `build.sh` with them, and refuses while
  `pgrep -f '^/Applications/Ox.app/Contents/MacOS/'` finds a process.
- `apple/macOS/test.py` `build_test_app` — copies a bundle under another bundle
  ID and re-signs it; the new test follows it.
- `scripts/dev.mjs`, `scripts/stack.mjs`, `scripts/hero.py` — run `bin/oxd`
  without `-menu-bar` and `Contents/MacOS/Ox` of the dev app, which has no
  bundled `oxd`. Unchanged.

## Decisions

- **Layout.** `Ox.app/Contents/Helpers/oxd.app/Contents/MacOS/{oxd,ox-mcp,ur}`,
  with `oxd.app/Contents/Info.plist` from a new `apple/oxd-Info.plist`:
  `CFBundleExecutable` `oxd`, `CFBundleIdentifier` `com.kkestell.ox.oxd`,
  `CFBundleName` `oxd`, `CFBundlePackageType` `APPL`, `LSMinimumSystemVersion`
  `26.0`, `LSUIElement` true. `Contents/Helpers` is where Apple's bundle layout
  puts helper apps; Chrome, Docker Desktop, and 1Password ship their background
  and helper processes as nested apps with their own bundle IDs the same way.
  `ox-mcp` and `ur` sit beside `oxd`, so `findBeside` and the `--mcp-config`
  path need no change. `build.sh` builds the helper only when given
  executables, as today it copies them only then; `make mac` and `make dev`
  produce the same app as today.
- **Construction.** Which app LaunchServices takes a process for is decided by
  the bundle enclosing its executable. Putting `oxd` in a bundle of its own
  makes registering it as Ox.app impossible, instead of correcting it at run
  time. `LSUIElement` in the helper's `Info.plist` is the one source of "no
  Dock icon", so `hideFromDock` and both `dock_*.go` files go; nothing else sets
  the activation policy. A bare `bin/oxd -menu-bar` is outside every workflow
  and gets no Dock handling.
- **Launch path.** `DaemonLauncher` keeps spawning the executable directly
  through the login shell, so `oxd` keeps the user's environment. The parent's
  probe showed a directly spawned `oxd` with `-menu-bar` registers under its
  enclosing bundle's ID.
- **Signing.** `build.sh` signs inside out, as `codesign` requires for nested
  code without `--deep`: each executable in the helper's `Contents/MacOS`, then
  `oxd.app`, then `Ox.app`, all with the same identity as today.
- **Requirements.** **Starting oxd from Ox.app**: opening Ox.app now launches
  it while its `oxd` runs, and connects to that `oxd`, which is what the
  requirement already says. **oxd in the menu bar**: unchanged; the item comes
  from `-menu-bar`, which Ox.app still passes.
- **Trust boundaries.** The OpenRouter key's Keychain item trusts the `oxd`
  that created it by designated requirement. The helper's main executable is
  signed with identifier `com.kkestell.ox.oxd` instead of `oxd`, so after the
  first install of this change macOS asks once whether `oxd` may read the key;
  Always Allow ends it. The Keychain service name stays `com.kkestell.ox`.
  `make install` keeps refusing while anything under
  `/Applications/Ox.app/Contents/` runs, which covers the helper and the old
  layout's `oxd`, so no old `oxd` starts the new `ur` or `ox-mcp`.

## Check your assumptions

None.

## Test plan

- **Opening Ox.app while its `oxd` runs launches Ox.** New script
  `apple/bundle_test.py`, run by `make mac-bundle-test`. No existing test
  builds Ox.app with its executables inside: the Mac UI tests copy the dev app,
  and XCUITest launches the app itself rather than through LaunchServices. The
  script:
  1. Copies `apple/build/Ox.app` (built by `make mac-app`) to
     `apple/build/OxBundleTest.app`, sets Ox's `CFBundleIdentifier` to
     `com.kkestell.ox.bundletest` and the helper's to
     `com.kkestell.ox.bundletest.oxd` with `PlistBuddy`, and re-signs ad hoc
     with `codesign --force --deep --sign -`, as `build_test_app` does. The
     copy keeps `open` from resolving to the installed Ox.app or its running
     `oxd`.
  2. Starts the copy's `Contents/Helpers/oxd.app/Contents/MacOS/oxd` with
     `-menu-bar`, `-openrouter-key-env`, and `-config`, `-socket`, `-db`,
     `-ur`, `-plugin`, and `-worktrees` under a `mkdtemp` directory in `/tmp`,
     with the Ur-only configuration `test.py`'s `Daemon.setup` writes, in a new
     session. Waits until `workspace/list` answers on the socket, failing with
     the log's tail if `oxd` exits first.
  3. Runs `open -g OxBundleTest.app --args --socket <socket>`, and waits, with a
     30-second deadline, until `pgrep -f` finds
     `OxBundleTest.app/Contents/MacOS/Ox`. Before this change that process
     never appears.
  4. In `finally`: SIGTERM the Ox process, SIGINT `oxd` and wait for it, remove
     the copy and the temporary directory.

## Implementation plan

1. `apple/oxd-Info.plist` (created): the helper's `Info.plist` as above.
2. `apple/build.sh` (modified): when given executables, create
   `Contents/Helpers/oxd.app/Contents/MacOS`, copy them there and
   `oxd-Info.plist` to `oxd.app/Contents/Info.plist`; sign each executable,
   then `oxd.app`, then `Ox.app`. Update the header comment.
3. `apple/Sources/Ox/OxApp.swift` (modified): pass
   `Bundle.main.bundleURL.appending(path: "Contents/Helpers/oxd.app/Contents/MacOS/oxd").path`,
   and update the `launcher` comment.
4. `cmd/oxd/menubar.go` (modified): drop the `hideFromDock()` call.
   `cmd/oxd/dock_darwin.go` and `cmd/oxd/dock_other.go` (deleted).
5. `Makefile` (modified): a `mac-app` target holding `install`'s two build
   lines; `install` depends on it and its `pgrep` guard matches
   `'^/Applications/Ox.app/Contents/'`; a `mac-bundle-test` target that depends
   on `mac-app` and runs `apple/bundle_test.py`. Add both to `.PHONY`.
6. `apple/bundle_test.py` (created): the test above.
7. Documentation below.
8. Checks: `make test`, `make mac-test`, `make mac-bundle-test`. Then a hand
   check with the installed app: `make install`, open Ox.app, ⌘Q, open it
   again, and see the window, with `lsappinfo list` showing `oxd` under
   `com.kkestell.ox.oxd`.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md` "Starting oxd": `DaemonLauncher` starts the `oxd` in
  Ox.app's helper app, `Contents/Helpers/oxd.app`, whose own bundle ID and
  `LSUIElement` make LaunchServices register it apart from Ox.app and keep it
  out of the Dock.
- `AGENTS.md` source map: remove `dock_darwin.go` and `dock_other.go`; add
  `apple/oxd-Info.plist` (the helper app's bundle metadata) and
  `apple/bundle_test.py` (opens Ox.app while its bundled `oxd` runs).
  "Verification": add `make mac-bundle-test` for how Ox.app's bundle is built.
