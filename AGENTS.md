# Ox

## Source layout

- `apple/Sources/Ox`: the macOS and iOS SwiftUI apps. `apple/Sources/OxKit`: the
  shared client library. `apple/Tests/OxKitTests`: Swift unit tests.
  `apple/UITests`, `apple/macOS/Tests`, `apple/iOS/Tests`: UI tests.
- `cmd/oxd`: the daemon entry point. `cmd/ox-mcp`: the bridge from harness MCP
  clients to `oxd`.
- `scripts/`: development tooling, each run by a `make` target.
  `scripts/oxd.py`: the development daemon launcher. `scripts/apple/`: the Apple
  apps' build, dev environment, UI test runners and their fixtures, and
  `ax.swift`. New tooling goes here behind a `make` target; one-off scripts go
  in `/tmp`, not the repository.
- `internal/server`: sessions, workspaces, protocol methods, and MCP tools.
  `internal/jsonrpc`: the JSON-RPC message format.
- `internal/agent`: the harness interface. Adapters are in `internal/claude`,
  `internal/pi`, and `internal/agy`; `internal/fake` is for tests.
  `internal/acp`: the ACP client used by `internal/agy`.
- `internal/autocheck`: Auto's shell checks and decision model. `cmd/autoeval`:
  evaluates those checks against recorded Bash calls.
- `internal/config`: daemon configuration. `internal/store`: SQLite storage.
  `internal/paths`: XDG paths.
- `skills/`: the skills `make install-skills` installs. `research/harnesses/`:
  research on the behavior of Claude Code, Pi, and Antigravity CLI.

## Scope

- Build all of what the task asks and nothing beyond it.
- Within the task, choose the design that leaves the code simplest, judged by
  the code that results and not by the size of the diff. That includes reshaping
  or deleting existing code the change builds on. Code the change does not build
  on stays as it is.
- Add a function, type, trait, parameter, option, or log line only when this
  change uses it. Code with one caller stays inline.
- Handle the requested behavior and failures that can affect it in normal use.
  Return other errors or panic. Don't expand the task to cover speculative edge
  cases.
- `internal/store` migrates existing `ox.db` databases when the schema changes.
- Validate input only at the trust boundaries below. Everything past them is
  valid.
- Update comments when the change alters a fact they state. Use comments to
  explain non-obvious reasons.
- Before finishing, read the full diff and delete every line the task does not
  need.

## Trust boundaries

- Untrusted: lines received by `oxd` over its Unix socket, which any process
  running as the user can send, or from paired clients; the on-disk `ox.db`
  schema before migration; harness process output; the configuration file (by
  default `~/.config/ox/config.json`); the XDG directory overrides used by
  `internal/paths` (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, and
  `XDG_RUNTIME_DIR`).
- Trusted: JSON-RPC request envelopes after `jsonrpc.Parse` and method
  parameters after validation; rows of `ox.db` after `internal/store` opens and
  migrates the database; arguments passed between functions in the workspace;
  files the running process wrote itself.

## Checks

Every commit that changes Go code, tests, build files or data the Go build reads
passes `make test-go`, which includes `make lint-go`. Documentation-only changes
do not need Go checks. `make format-go` fixes Go formatting.

Also run, when the change touches:

- Harness adapters or session rules: `make test-live`.
- The Apple clients or the streams they read: `swift test --package-path apple`.
  Verify UI changes in the running app, as below.
- Behavior the UI tests check: `make test-ios`, which runs in a disposable
  simulator, and `make test-mac`, which takes over the pointer and keyboard, so
  ask before running it.

To see UI changes, run `make dev-mac` or `make dev-ios` in the background. Each
builds the checkout's app and opens it on a fresh `oxd` seeded with workspaces
and sessions in many states: running and finished processes, child sessions, an
approval, a session still working, long transcripts with code. Sessions run Pi
against a scripted stand-in model, so no real model is used. `SELECT=<title>`
opens a seeded session; the scenario is in `scripts/apple/dev.py`. Quitting the
app stops `oxd` and deletes its files.

Check the running Mac app as text with `swift scripts/apple/ax.swift`: `tree
[TEXT]` prints elements with their frames, and `press TEXT --watch` presses one
and reports how its top moves, which catches layout jumps. Screenshots are a
last resort, for what the accessibility tree cannot show, such as color.

To test the checkout's daemon with real harnesses in the installed Mac app,
start `make run-dev` in the background. Once `.state/oxd.sock` accepts
connections, run from the checkout:

```sh
open -n -a /Applications/Ox.app --args --socket "$PWD/.state/oxd.sock"
```

This uses the installed Mac client, not Swift code from the checkout.

## Verification

- Test what callers rely on, with the simplest check that catches the failure.
  No test-only behavior or interfaces in production code.
- A verdict must not depend on timing or scheduling. Deadlines only detect
  hangs. One run must suffice.
- Use real resources only for properties that depend on them. Isolate them and
  clean up.
- Fix a flaky test by correcting its false assumption, never by retrying.
- Verify in the intended environment and report what you didn't check.

## Documentation

Do not create documentation. Clean, well-commented code and Git history are our
documentation. Keep the notes in `research/harnesses/` up to date as we learn
more about the harnesses we support.

Ask the user for permission before adding anything to `AGENTS.md`. Simple
mechanical fixes that do not change the instructions need no permission.
