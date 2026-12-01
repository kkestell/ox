# Ox.app starts its own oxd, with a menu bar item

## Goal

Ox runs only through `make dev` today: a terminal holds `oxd`, and Ox.app is a client that dials a socket. After this change, `make install` puts a self-contained Ox.app in `/Applications`. Opening it connects to the `oxd` serving the default socket, or starts the `oxd` bundled inside it. That `oxd` shows a menu bar item while it runs, whose Quit stops it as Ctrl-C does, and it outlives Ox.app. `make dev` keeps working as today, with every stack's state under its own checkout's `.state/`, so a dev stack never touches the installed Ox's sessions.

## Related code

- `cmd/oxd/main.go` — flags, startup checks, `run` (listen, serve, signal handling, second-signal kill), `listen` (flock on the socket directory; refuses a second server with "another oxd is serving").
- `cmd/oxd/main_test.go` — startup tests that exec `main` through `OXD_TEST_MAIN`; `run`'s signature is free to change.
- `scripts/dev.mjs` — passes `.state/` paths and `--socket` only in a linked worktree.
- `macos/Sources/Ox/OxApp.swift` — `Options.socket`, the `Store`'s `dial` closure.
- `macos/Sources/OxKit/Connection.swift` — `dial(path:)`, `defaultSocketPath(environment:)`.
- `macos/Sources/OxKit/Store.swift` — `start` sets `link = .down(error:)` on a failed dial and retries every `retryDelay`; `TranscriptView` shows that error under "Can't Connect to oxd" until the listing loads.
- `macos/build.sh`, `Makefile` — bundle build and targets.
- `internal/claude/claude.go` `launchEnv` — strips `ANTHROPIC_*` from Claude's environment, so a full shell environment keeps **Subscription billing**.

## Decisions

- **Who starts oxd.** Ox.app's `--socket` flag decides. With `--socket`, Ox.app only dials that socket, as today; it never starts a daemon. Without it, Ox.app owns the default socket: at launch, and only at launch, it dials the default socket once, and when that fails it starts the `oxd` beside its own executable in `Contents/MacOS`, then hands off to `Store.start` as today. `scripts/dev.mjs` always passes `--socket` (decision 2), so a dev Ox.app never starts a daemon. A dev-built app opened without `--socket` while nothing serves the default socket reports "oxd not found in Ox.app" through the same error path below.
- **Socket agreement.** A Finder launch has no `XDG_*` variables, while the user's shell may set them. Ox.app passes `-socket=<its default socket>` to the `oxd` it starts, so the app and daemon always agree on the socket. The database, configuration, Ur directory, and worktrees resolve in `oxd` from the shell's environment, exactly as for `bin/oxd` run in a terminal (decision 2).
- **Environment.** Ox.app starts `oxd` through the user's login shell, taken from the account record (`getpwuid(getuid()).pw_shell`), as `<shell> -l -i -c "exec '<oxd>' -menu-bar '-socket=<socket>'"`. `-l -i` sources the profile and rc files, which is where `claude`, `git`, and Homebrew reach `PATH`. `exec` makes the shell become `oxd`, so the pid Ox.app holds is `oxd`'s. Each argument is single-quoted, a form sh, bash, zsh, fish, and tcsh all accept; a path containing `'` fails the launch with an error naming it. `OPENROUTER_API_KEY` is out of scope: `oxd` gets it only if the user's shell exports it, and Ur sessions otherwise refuse sends as **Ur sessions** already says.
- **Detaching and output.** Ox.app spawns with `posix_spawn` and `POSIX_SPAWN_SETSID`, so `oxd` has its own session and process group and gets no signal Ox.app's group gets. File actions open stdin on `/dev/null`, stdout on the log appended (`O_WRONLY|O_CREAT|O_APPEND`, mode 0600), and dup stdout onto stderr. No pipe connects the two processes, so `oxd` never writes to a closed pipe after Ox.app quits. Append mode keeps a racing loser's writes from clobbering the winner's. The log is `ox/oxd.log` beneath `$XDG_STATE_HOME` or `~/.local/state`, resolved in Swift beside `defaultSocketPath` as `defaultLogPath(environment:)`; Ox.app creates its directory (0700). The shell's own errors, such as a failed `exec`, land in the same log.
- **Start failures reach the window.** A new `DaemonLauncher` in OxKit wraps `dial`. Its state is one enum: `idle` (nothing started, or the started `oxd` has answered), `starting(pid)`, `failed(reason)`. A `DispatchSource` process-exit source on the main queue reaps the child with `waitpid`. An exit while `starting` becomes `failed("oxd exited with status N: <last line of the log>")`; an exit while `idle` only reaps, so a daemon quit after it answered shows the lost connection exactly as today (decision 1). `DaemonLauncher.dial` returns the descriptor and moves to `idle` on success; on failure it throws the `failed` reason when there is one, else the dial error. The `Store` is unchanged: its retry loop keeps dialing, the reason shows under "Can't Connect to oxd", and a daemon that starts later still connects.
- **Two launches racing.** LaunchServices activates a running Ox.app instead of opening a second, so a race needs `open -n`. Both launches fail their first dial and both start an `oxd`; `listen`'s flock lets one bind, and the other exits 1 with "another oxd is serving <socket>" in the log. The losing app's window shows that reason until its next dial, at most `retryDelay` later, reaches the winner and clears it. Both windows end connected to the one `oxd`.
- **Menu bar and the main thread.** Use `fyne.io/systray` v1.12.2. Probed in this session: a `-race` cgo build of a bare Go binary showed its status item in the menu bar, registered as `BackgroundOnly` with no Dock icon, delivered SIGINT through `signal.Notify` while `systray.Run` held the main thread, and returned from `Run` after `systray.Quit` from another goroutine. It builds for Linux with `CGO_ENABLED=0` (D-Bus, pure Go), so `make test` on CI's Ubuntu needs no build tags. The package's `init` calls `runtime.LockOSThread`, pinning `main` to the main thread in every `oxd`; nothing else in `oxd` cares which thread `main` runs on.
- **oxd's structure.** `main` calls `listen` itself and passes the listener to `run`, so `run` keeps everything after the bind. Without `-menu-bar`, `main` calls `run` as today. With it, `main` calls `systray.Run`; `onReady` sets the template icon, the tooltip "Ox", and a Quit item, then starts `run` in a goroutine that, when `run` returns, records its error and calls `systray.Quit`. `main` then exits with that error as today. Binding first means the icon appears only once this `oxd` owns the socket, so a racing loser shows no icon. Quit calls `syscall.Kill(os.Getpid(), syscall.SIGINT)`: the stop goes through `run`'s one signal path, and a second Quit is the second signal that kills `children` and exits at once, as **Stopping oxd** says. The item stays clickable while `oxd` stops.
- **make install.** Builds `ox-mcp`, `oxd`, and `ur` without `-race` into `macos/build/bin/`, runs `macos/build.sh macos/build/bin/ox-mcp macos/build/bin/oxd macos/build/bin/ur`, which copies the executables it is given into `Contents/MacOS` before `codesign`, then replaces `/Applications/Ox.app` with `ditto`. It first refuses, with "quit Ox and its menu bar oxd first", while `pgrep -f '^/Applications/Ox.app/Contents/MacOS/'` finds a process: replacing the bundle under a running `oxd` would have the old `oxd` start the new `ur` and `ox-mcp`. `findBeside` already finds `ox-mcp` and `ur` beside the bundled `oxd`.
- **make dev.** `scripts/dev.mjs` drops its linked-worktree condition: every checkout passes the `.state/` paths, the shared `ox-dev-worktrees` directory, and `--socket` (decision 2). `.state/` is already ignored. Rebuild and restart are unchanged.
- **Requirements.** **Lost connection** holds: after Quit from the menu bar the window says the connection dropped, fails pending requests, and keeps redialing; it reconnects to an `oxd` the user starts by relaunching Ox.app. **Work outlives the app** holds, since `oxd` is in its own session with no pipes to Ox.app. **Stopping oxd** holds through the signal path. **Socket safety** holds through the unchanged `listen`. **Configuration checks** reach the user through the launcher's `failed` reason. **Subscription billing** holds because `launchEnv` strips `ANTHROPIC_*` from the shell's environment.
- **Ownership.** `DaemonLauncher` owns the one started process and its state; its cleanup is the reap on exit, and an app that quits first leaves reaping to launchd. Its one race, a dial succeeding while the process exits, resolves to `idle` because both run on the main queue and the state moves to `idle` only on a successful dial.
- **Settling.** The launch adds one wait: the process-exit source, ended by `oxd`'s exit or the app's. A shell rc file that hangs leaves Ox.app showing the dial error until the user fixes it; no bound is added for that.
- **Trust boundaries.** `oxd` gets the user's own login-shell environment, the same one a terminal gives `bin/oxd`. The log is 0600 in a 0700 directory. The socket and its directory are unchanged.

## Check your assumptions

1. **`make install` refuses while the installed Ox runs.**
   - **Plan:** Reinstalling stops with a message until you quit Ox.app and its menu bar daemon. Your running sessions are never swapped to a new version underneath you.
   - **Alternative:** Install over a running Ox. The old daemon keeps running the old code but launches the new helper programs until you quit it, so a change to how they talk to each other could break sessions until you restart it.
2. **New requirement, "Starting oxd from Ox.app."**
   - **Plan:** "Opening Ox.app connects to the `oxd` already running, or starts one with the user's login shell environment when none is. Quitting Ox.app leaves that `oxd` running, and if it fails to start, Ox.app shows why."
   - **Alternative:** Leave it out of the requirements; the behavior would then have no sweep or review checking it.
3. **New requirement, "oxd in the menu bar."**
   - **Plan:** "An `oxd` that Ox.app started shows in the menu bar while it runs, and quitting it there stops it as any other stop request does."
   - **Alternative:** As above.
4. **Changed requirement, "Ox's own files": Ox.app keeps a daemon log.**
   - **Plan:** The daemon Ox.app starts writes its log to `~/.local/state/ox/oxd.log`, appended across runs and never trimmed. New text: "Ox's own bookkeeping writes only its database, its socket, the configuration it writes on first start, Ur's saved conversations, and the log of an `oxd` that Ox.app started. In the user's repositories, Ox writes only the worktrees and branches of worktree sessions."
   - **Alternative:** Write each run's log fresh, which keeps the file small but loses the previous run's log, including the reason a daemon crashed, once Ox.app is reopened.

## Test plan

- Launcher, Ox.app (`make mac-test`), new `macos/Tests/OxKitTests/DaemonLauncherTests.swift`, since no existing test spawns processes: with `/bin/sh` as the shell and a stand-in `oxd` script that writes its arguments, its process group (`ps -o pgid= -p $$`), and a marker line to its stdout and exits 3, assert that the log holds both the arguments and the marker, that the child's process group differs from the test's, and that `dial` on a socket nobody serves then throws "oxd exited with status 3: <marker>". A second case: a stand-in that binds nothing and keeps running, then is killed after a successful `dial` to a socket the test serves, leaves `dial` throwing the plain dial error, not an exit reason.
- `defaultLogPath(environment:)`, Ox.app, `ConnectionTests` beside the existing `defaultSocketPath` cases.
- oxd startup with `listen` moved into `main`, Go, the existing `TestDaemonOwnsSocketAndDatabaseUntilShutdown` and `TestListen*` cases, unchanged.
- Menu bar, by hand after `make install`, since CI has no window server: the item appears with no Dock icon; Quit stops `oxd` and the open window shows the lost connection; quitting Ox.app leaves the item and `oxd` running and relaunching reconnects; relaunching after Quit starts a fresh `oxd` with sessions intact; a Claude session runs (shows `claude` on `PATH`) and a worktree session is created (shows `git`); `make dev` in the main checkout shows no menu bar item and its sessions are separate from the installed Ox's.

## Implementation plan

1. `go get fyne.io/systray@v1.12.2`; `go mod tidy`.
2. `cmd/oxd/menubar.png` (created): an 18×18 pt template image at 2× (36×36 px, black on transparent), rendered from the ring in `macos/icon.svg` with `rsvg-convert`. `cmd/oxd/menubar.go` (created): `//go:embed menubar.png`, and `runInMenuBar(run func() error) error` as Decisions describes.
3. `cmd/oxd/main.go` (modified): the `-menu-bar` flag ("show a menu bar item with Quit; Ox.app passes it"); `listen` called in `main`, `run` taking the listener; the menu-bar branch.
4. `macos/Sources/OxKit/Daemon.swift` (created): `defaultLogPath(environment:)` and `DaemonLauncher` (start with `posix_spawn`, `POSIX_SPAWN_SETSID`, file actions; exit source; `dial`). `macos/Sources/OxKit/Connection.swift` (modified) only if `defaultLogPath` reads better beside `defaultSocketPath`; keep one place for the state-directory rule.
5. `macos/Sources/Ox/OxApp.swift` (modified): `Options.socket` becomes optional (`--socket` value or nil); without it, the app uses the default socket and, in `.task` before `store.start()`, asks the launcher to start `Bundle.main`'s `oxd` when a first dial fails; the `Store`'s `dial` closure calls `launcher.dial(path:)`.
6. `macos/Tests/OxKitTests/DaemonLauncherTests.swift` (created), `macos/Tests/OxKitTests/ConnectionTests.swift` (modified).
7. `macos/build.sh` (modified): copy each executable argument into `Contents/MacOS` before `codesign`.
8. `Makefile` (modified): `install` target as Decisions describes, added to `.PHONY`, with a comment.
9. `scripts/dev.mjs` (modified): always pass the `.state/` paths and `--socket`; reword its comment.
10. Documentation and requirements below.

## Requirement changes

- **Added** (under "oxd"): **Starting oxd from Ox.app.** Opening Ox.app connects to the `oxd` already running, or starts one with the user's login shell environment when none is. Quitting Ox.app leaves that `oxd` running, and if it fails to start, Ox.app shows why.
- **Added** (under "oxd"): **oxd in the menu bar.** An `oxd` that Ox.app started shows in the menu bar while it runs, and quitting it there stops it as any other stop request does.
- **Changed:** **Ox's own files.** Old: "Ox's own bookkeeping writes only its database, its socket, the configuration it writes on first start, and Ur's saved conversations. In the user's repositories, Ox writes only the worktrees and branches of worktree sessions." New: "Ox's own bookkeeping writes only its database, its socket, the configuration it writes on first start, Ur's saved conversations, and the log of an `oxd` that Ox.app started. In the user's repositories, Ox writes only the worktrees and branches of worktree sessions."

## Documentation updates

- `README.md`: Quick start leads with `make install` and opening Ox.app; `make dev` keeps every checkout's configuration, state, and socket under `.state/`; Ox.app's `--socket` dials that socket and never starts `oxd`; the Files table gains the `oxd` log (Ox.app's, no flag); `oxd -menu-bar`.
- `docs/architecture.md`: the `cmd/oxd` row gains the menu bar item; the macOS app section gains `DaemonLauncher` and how Ox.app starts and detaches `oxd`.
- `AGENTS.md` Source Map: `cmd/oxd/menubar.go`, `cmd/oxd/menubar.png`, and `macos/Sources/OxKit/Daemon.swift`; the `Makefile` entry mentions install.
