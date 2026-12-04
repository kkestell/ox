# Ox

<p>
  <img src="docs/images/mac.png" alt="Ox on the Mac" height="480">
  <img src="docs/images/ios.png" alt="Ox on iPhone" height="480">
</p>

Ox puts all your coding agent work in one place. Every project, every harness,
every model, in one native app for Mac and iPhone. Sessions run on the Mac and
are available on either device.

## Features

- Run Claude Code with your Claude subscription alongside Ur, Ox's built-in
  harness for OpenRouter models, and Pi with your own Pi setup.
- Run sessions across your local repositories, each in its own Git worktree on
  a new branch by default, so several sessions can change the same codebase at
  once.
- Let any session hand work to child sessions on any harness and message them.
  Each child reports its finished turns back to its parent.
- Let top-level sessions start other top-level sessions, once you approve each.
  The new session has no link to its starter: no reports, no messaging.
- Let sessions read each other's transcripts, so agents working in the same
  codebase can divide the work and settle what they share.
- Approve tool calls, answer questions, and send follow-up prompts mid-turn.
- Run your own skills in Claude sessions as `/ox:<name>`.
- Keep sessions running after you quit Ox.app. Transcripts survive restarts,
  and idle sessions park and resume automatically.

See [docs/functional-requirements.md](docs/functional-requirements.md) for the
full behavior Ox guarantees.

## Requirements

- macOS 26 or later and Xcode
- iOS 26 or later and Tailscale on both devices, for Ox on iPhone
- Go (see `go.mod` for the version)
- Node.js, for `make dev`, `make test`, and `make skills`
- dprint, for `make docs` and the pre-commit hook
- Claude Code (`claude` on `PATH`) for Claude sessions
- Pi (`pi` on `PATH`), logged in to the providers of its models, for Pi
  sessions; see [configuration](docs/configuration.md) for which models Ox offers
- An OpenRouter API key, saved in Ox.app's Settings, for Ur sessions and Auto's
  decision model
- `git` for worktree sessions

## Quick start

Build Ox.app with `oxd` inside it, install it in `/Applications`, and open it:

```sh
make install
open /Applications/Ox.app
```

Quit the installed Ox.app and its menu bar `oxd` before reinstalling.
See [oxd](docs/functional-requirements.md#oxd) for how Ox.app starts and stops
its daemon.

To develop Ox, run `oxd` and Ox.app built from the checkout:

```sh
make dev
```

This builds `oxd` and Ox.app and opens the app on that `oxd`. Quitting the app
leaves `oxd` and its sessions running. Press Enter in the `make dev` terminal,
or run `make restart`, to rebuild, restart whichever changed, and reopen the
app. Ctrl-C stops both. Every checkout's `make dev` keeps its configuration,
state, and socket under `.state/`, and the app uses that socket, so it runs
beside the installed Ox and other checkouts. `make dev` and `make live` take
the OpenRouter API key from `OPENROUTER_API_KEY` in the main checkout's `.env`.

To build and run them directly:

```sh
make build
bin/oxd   # in one terminal
make mac
open apple/build/Ox.app
```

`oxd` requires `ox-mcp` and `ur` in the same directory. Run `bin/oxd -help` for
its flags; `-menu-bar` shows the menu bar item, which Ox.app passes to the
`oxd` it starts.

## iPhone

On the Mac that runs Ox, connect Tailscale, set
[`iphone_port`](docs/configuration.md) to a free port such as `17840`, and
restart `oxd`.

Use this setup on your own Mac and private tailnet. Anyone who can connect
through your Tailscale rules or through loopback on the Mac can control the
sessions.

Install Ox on a paired iPhone with `make iphone`, which builds it in Release
with the development team in `apple/iOS/Ox.xcconfig`. With several paired
iPhones, choose one with `make iphone IPHONE=<udid>`. With Tailscale connected
on the phone, open Connection in Ox and scan the code in Ox.app's Settings, or
enter the Mac's Tailscale address and the port.

## Files

[docs/configuration.md](docs/configuration.md) gives the locations of the
configuration file and the skills directory. `oxd` keeps its other files in the
XDG base directories, beneath an `ox` directory, and each has a flag that
chooses another path:

| File              | Default location                                                      | Flag         |
| ----------------- | --------------------------------------------------------------------- | ------------ |
| Database          | `$XDG_STATE_HOME/ox/ox.db` (`~/.local/state/ox/ox.db`)                | `-db`        |
| Ur conversations  | `$XDG_STATE_HOME/ox/ur/` (`~/.local/state/ox/ur/`)                    | `-ur`        |
| Socket            | `$XDG_RUNTIME_DIR/ox/oxd.sock`, or `oxd.sock` beside the database     | `-socket`    |
| Session worktrees | `$XDG_DATA_HOME/ox/worktrees/` (`~/.local/share/ox/worktrees/`)       | `-worktrees` |
| Claude's plugin   | `$XDG_DATA_HOME/ox/plugin/` (`~/.local/share/ox/plugin/`)             | `-plugin`    |
| Pi's extension    | `$XDG_DATA_HOME/ox/pi/ox.js` (`~/.local/share/ox/pi/ox.js`)           | `-pi`        |
| `oxd` log         | `$XDG_STATE_HOME/ox/oxd.log` (`~/.local/state/ox/oxd.log`)            |              |

The `oxd` log is Ox.app's: the output of each `oxd` it starts, appended
across runs.

## Development

```sh
make build       # build the Go binaries into bin/
make test        # run linters, Go tests (with -race), and the dev runner's tests
make live        # run live tests against Claude Code (Haiku), Ur (OpenRouter), and Pi (Haiku through opencode-go)
make format      # gofmt
make docs        # format docs/ with dprint
make hooks       # install the git pre-commit hook
make skills      # install the ox-dev-* workflow skills for your coding agents
make mac         # build the macOS app into apple/build/Ox.app
make kit-test    # run the tests of OxKit, the logic the Mac and iPhone apps share
make mac-ui      # run the macOS app's UI tests, which take over the screen (ONLY=Class or Class/testName)
make ios         # build the iPhone app for Simulator
make iphone      # build the iPhone app in Release and install it on a paired iPhone
make release     # build Ox.app with oxd inside, into apple/build/Ox.app
make install     # build that Ox.app, check that it opens, and install it into /Applications
```

`apple/iOS/test.py` runs the iPhone UI tests using Xcode and an installed iOS
Simulator runtime, with a disposable simulator and daemon.

`scripts/hero.py mac` and `scripts/hero.py ios <simulator-id>` take screenshots
of Ox.app on the Mac and, in dark mode, on iPhone, into `apple/build/hero/`.
Each shows synthetic workspaces, nested sessions, and a transcript served by a
stand-in `oxd`.

Ox.app reads two flags, passed through `open`:

```sh
open -n -W apple/build/Ox.app --args --socket PATH -select ID
# --socket PATH  dial oxd at PATH, and never start one
# -select ID     open on session ID
```

## Documentation

- [docs/functional-requirements.md](docs/functional-requirements.md) — user-facing behavior
- [docs/architecture.md](docs/architecture.md) — package layout, concurrency, and Ox.app structure
- [docs/configuration.md](docs/configuration.md) — the configuration file
- [docs/orchestration.md](docs/orchestration.md) — running several sessions on one goal
- [docs/protocol.md](docs/protocol.md) — `oxd` JSON-RPC protocol and MCP tools
- [docs/harnesses/claude-code.md](docs/harnesses/claude-code.md) — observed Claude Code CLI behavior
- [docs/harnesses/pi.md](docs/harnesses/pi.md) — observed Pi RPC behavior
- [AGENTS.md](AGENTS.md) — instructions for agents
- [agents/workflow.md](agents/workflow.md) — how changes are planned, reviewed, and merged
