# Ox.app starts its own oxd, with a menu bar item

## Scope and coverage

Uncommitted changes on `ox-app-daemon` over base `e2b49c6` (HEAD equals the base), reviewed against `agents/plans/2026-12-01-ox-app-daemon.md`: `cmd/oxd/main.go`, `cmd/oxd/menubar.go`, `cmd/oxd/menubar.png`, `macos/Sources/OxKit/Daemon.swift`, `macos/Sources/OxKit/Connection.swift`, `macos/Sources/Ox/OxApp.swift`, `macos/build.sh`, `Makefile`, `scripts/dev.mjs`, the tests, and the documentation and requirement edits. The requirement edits match the plan's Requirement changes word for word, under "oxd".

The review also judges four choices the implementer reported: the launch check in `OxApp.init()`, `POSIX_SPAWN_CLOEXEC_DEFAULT`, `defaultLogPath` in `Connection.swift`, and a Quit before `run` registers its signal handler (F4 to F7).

Gaps:

- The plan's manual checks after `make install` were not run: installing into `/Applications` was out of bounds for this review. That covers the menu bar item, the Dock icon, Quit from the menu bar against an open window, and an Ox.app that starts its own `oxd` through the user's real login shell. Ox.app starting `oxd` end to end was not run on scratch paths either, because the started `oxd` takes its database from the shell's environment, which is the user's real database.
- A `-menu-bar` `oxd` built from this tree was run on scratch paths. It bound the socket, refused a second `oxd` with "another oxd is serving", and exited 0 on SIGINT. The menu item was not clicked.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                    |
| -- | -------- | ------------- | -------- | ------ | -------------------------------------------------------- |
| F1 | Medium   | Requirements  | Fix      | Open   | Window says "Can't Connect to oxd" while its oxd starts  |
| F2 | Low      | Testing       | Fix      | Open   | Launcher test never checks that stderr reaches the log   |
| F3 | Low      | Documentation | Fix      | Open   | Comment says tcsh accepts the launch command             |
| F4 | Low      | Requirements  | Rejected | —      | Quit before the signal handler kills oxd outright        |
| F5 | Low      | Intent        | Rejected | —      | Launch check in `OxApp.init()` instead of `.task`        |
| F6 | Low      | Process I/O   | Rejected | —      | `POSIX_SPAWN_CLOEXEC_DEFAULT` on the spawn               |
| F7 | Low      | Construction  | Rejected | —      | `defaultLogPath` lives in `Connection.swift`             |

## F1. Window says "Can't Connect to oxd" while its oxd starts

Medium · Requirements · Fix · `macos/Sources/OxKit/Daemon.swift:68`

Whenever Ox.app starts its own `oxd`, which is every launch after a reboot or after Quit from the menu bar, the window shows "Can't Connect to oxd — could not connect to …/oxd.sock: No such file or directory" until `oxd` answers. `init()` spawns the login shell and returns at once. `.task` then calls `store.start()`, whose first dial fails because the shell has not yet run `exec` on `oxd`. `DaemonLauncher.dial` is in `.starting` and rethrows the plain dial error, so `Store.start` sets `link = .down(error:)` and `TranscriptView` shows the error view in place of the progress view. The error stays up through the login shell (0.8 to 1.1 s for `zsh -l -i -c exit` on this machine), `oxd`'s startup, and up to one more `retryDelay` (1 s).

**Starting oxd from Ox.app** says Ox.app shows why `oxd` failed to start. Here it reports a failure while the start is succeeding, on the most common launch path. A user would report that.

### Evidence

Traced from the source: `OxApp.swift:19-29` (spawn, no wait), `OxApp.swift:33-35` (`.task` → `store.start()`), `Daemon.swift:68-77` (a failure while `.starting` rethrows the dial error), `Store.swift:169-178` (`link = .down(error: "\(error)")`), `TranscriptView.swift:67-74` (`.down(error?)` shows "Can't Connect to oxd"; `.down(nil)` shows `ProgressView`). Login-shell timing was measured with `/usr/bin/time -p zsh -l -i -c exit`.

### Action

What the window shows while Ox.app's own `oxd` comes up is a product choice the plan did not settle. It has not yet been put to the user. Recommendation: show the progress view Ox.app already shows before its first connection, and show the error only after the start fails. A shell rc file that hangs would then leave a spinner up instead of a dial error. The plan already accepts that this case gets no bound.

Fix at the cause. The launcher knows it is starting, so a failed dial while `.starting` should report "starting" rather than the dial error. The `Store` should map that to `.down(error: nil)`, a state `TranscriptView` already renders as progress. Tests: in `DaemonLauncherTests`, a stand-in that stays up without binding leaves `dial` reporting "starting"; in `StoreTests`, a dial that reports "starting" leaves `link == .down(error: nil)`, and a later plain failure sets the error.

## F2. Launcher test never checks that stderr reaches the log

Low · Testing · Fix · `macos/Tests/OxKitTests/DaemonLauncherTests.swift:61`

`oxd` reports every startup failure through `log.Fatal`, which writes to stderr: a configuration error, a missing `ox-mcp` or `ur`, "another oxd is serving". The reason the window shows is the log's last line, so it depends on the `adddup2(1, 2)` file action surviving `POSIX_SPAWN_CLOEXEC_DEFAULT`. The stand-in in `anExitBeforeAnsweringShowsItsStatusAndLastLogLine` writes its marker to stdout only. Dropping the dup2 would still pass the suite and would leave the user with only "oxd exited with status 1".

### Evidence

A C probe with the same flags and file actions (`SETSID | CLOEXEC_DEFAULT`, open 0 and 1, dup2 1→2) wrote both the `echo out` and `echo err >&2` lines to the log. The behavior is correct today, but no test covers it.

### Action

In the existing test, write the marker line to stderr (`echo "the marker line" >&2`) and keep the `hasSuffix` and `"oxd exited with status 3: the marker line"` assertions.

## F3. Comment says tcsh accepts the launch command

Low · Documentation · Fix · `macos/Sources/OxKit/Daemon.swift:48`

The comment says sh, bash, zsh, fish, and tcsh all accept the single-quoted command. tcsh does not accept the invocation: `/bin/tcsh -l -i -c 'echo tcsh-ok'` prints "Unknown option: `-l'" and exits 1, because tcsh takes `-l` only as its sole flag. A tcsh login shell is an unusual macOS environment, and the launcher already shows that exit and the log's last line in the window, so the behavior needs no change. The comment is wrong.

### Evidence

Ran `/bin/tcsh -l -i -c 'echo tcsh-ok' </dev/null`: "Unknown option: `-l'", exit 1.

### Action

Remove tcsh from the comment's list of shells.

## F4. Quit before the signal handler kills oxd outright

Low · Requirements · Rejected · `cmd/oxd/main.go:105`

`runInMenuBar` shows the item once `listen` has bound the socket. `run` registers `signal.Notify` only after `store.Open` and `server.New`, so a Quit clicked in that window ends `oxd` by SIGINT's default action.

### Evidence

Traced `main.go:70-84` and `run` (`main.go:91-106`), and `server.New` (`internal/server/server.go:68-110`). Until `Serve` accepts a connection, `oxd` has started no Claude process, Ur command, or worktree. `server.New` loads every session parked. A later start replaces the stale socket, as **Socket safety** requires.

### Action

Rejected: not reached in normal use, and harmless when it is. It needs a click on Quit within the database load right after the item appears. At that moment **Stopping oxd** has nothing to stop. The outcome matches Ctrl-C in a terminal at the same moment, which predates this change.

## F5. Launch check in `OxApp.init()` instead of `.task`

Low · Intent · Rejected · `macos/Sources/Ox/OxApp.swift:19`

The plan put the first dial and the start in `.task`, before `store.start()`.

### Action

Rejected. `init()` serves the plan's decision ("at launch, and only at launch") better than `.task`. `.task` runs again each time the `Window` scene reappears and would start a second `oxd` after a menu bar Quit. The check runs once, before `store.start()`, and its one synchronous Unix-socket dial does not block on anything normal use reaches.

## F6. `POSIX_SPAWN_CLOEXEC_DEFAULT` on the spawn

Low · Process I/O · Rejected · `macos/Sources/OxKit/Daemon.swift:108`

The plan named only `POSIX_SPAWN_SETSID`.

### Action

Rejected. The flag keeps Ox.app's other descriptors, including its connection to an `oxd`, out of a daemon that outlives the app. The probe in F2 shows that the file actions' stdin, stdout, and dup'd stderr still reach `oxd`. F2 adds the test that guards this.

## F7. `defaultLogPath` lives in `Connection.swift`

Low · Construction · Rejected · `macos/Sources/OxKit/Connection.swift:155`

### Action

Rejected. Implementation plan step 4 allows this placement. `defaultLogPath` and `defaultSocketPath` now share the private `stateDirectory`, so the state-directory rule lives in one place, and `ConnectionTests` covers it.

## Checks run

- `make test` (lint, `go test -race ./...`, `node --test scripts/stack.test.mjs`): passed.
- `make mac-test`: passed, 164 tests in 12 suites, including both `DaemonLauncherTests`.
- `GOOS=linux CGO_ENABLED=0 go build ./cmd/oxd`: passed, so CI's Ubuntu `make test` builds the `systray` dependency.
- `-menu-bar` `oxd` built without `-race` on scratch paths: bound the socket, a second one exited 1 with "another oxd is serving", and the first exited 0 on SIGINT.
- Blocked: the plan's manual checks after `make install`, for which this review had no permission to install into `/Applications`.

## Verification 1

Checked uncommitted changes on `ox-app-daemon` over base `e2b49c6` (HEAD unchanged) after the fixes. For F1, the user chose to show the progress view while Ox.app's own `oxd` starts, and the error only after the start fails.

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | `DaemonLauncher.dial` (`Daemon.swift:68-79`) throws `LaunchError.starting` while `.starting`, and `Store.start` (`Store.swift:176-181`) maps it to `.down(error: nil)`, which `TranscriptView` renders as `ProgressView`. A failed start still throws `LaunchError.failed(reason)` and shows the error. Guarded by `DaemonLauncherTests.aStartedOxdThatHasNotAnsweredReportsStarting` and `StoreTests.aStartingOxdShowsNoErrorUntilADialFails`, both passing. `docs/architecture.md` ("Starting oxd") and the `Link` comment describe the new state. |
| F2 | Resolved | The stand-in in `anExitBeforeAnsweringShowsItsStatusAndLastLogLine` writes its marker to stderr (`DaemonLauncherTests.swift:61`), and the test asserts the log's suffix and the `LaunchError.failed("oxd exited with status 3: the marker line")` reason. Passing. |
| F3 | Resolved | The comment at `Daemon.swift:48` no longer lists tcsh. |

No new findings. The changes since the review are the `LaunchError` enum, which replaces the struct; the `.starting` branch in `Store.start`; the two tests; and the documentation lines. A lost connection still reaches `.down(error: reason)` through the unchanged path at `Store.swift:761`, and the launcher is `.idle` after any successful dial, so a later redial shows the plain dial error as before.

Checks run:

- `make mac-test`: passed, 166 tests in 12 suites.
- `make test` (lint, `go test -race ./...`, stack tests): passed.
- Blocked, as before: the plan's manual checks after `make install`, for which this review had no permission to install into `/Applications`.

## Verdict

`Ready to commit` once the user runs the plan's manual checks after `make install`. F1, F2, and F3 are resolved, and F4 to F7 are rejected.
