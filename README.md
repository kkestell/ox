# Ox

Ox puts all your coding agent work in one place. Every project, every harness,
every model, in one native app for Mac and iPhone. Sessions run on the Mac and
are available on either device.

## Features

- Run Claude Code with your Claude subscription alongside Ur, Ox's built-in
  harness for OpenRouter models.
- Run sessions across your local repositories, each in its own Git worktree on
  a new branch by default, so several sessions can change the same codebase at
  once.
- Let any session hand work to child sessions on any harness, and let the
  sessions you create start top-level sessions too. Each reports its finished
  turns back to the session that started it.
- Let sessions message each other and read each other's transcripts, so agents
  working in the same codebase can divide the work and settle what they share.
- Approve tool calls, answer questions, and send follow-up prompts mid-turn.
- Keep sessions running after you quit Ox.app. Transcripts survive restarts,
  and idle sessions park and resume automatically.

See [docs/functional-requirements.md](docs/functional-requirements.md) for the
full behavior Ox guarantees.

## Requirements

- macOS with the Command Line Tools, for Ox on Mac
- Xcode, iOS 18 or later, and Tailscale on both devices, for Ox on iPhone
- Go (see `go.mod` for the version)
- Node.js, for `make dev`
- Claude Code (`claude` on `PATH`) for Claude sessions
- `OPENROUTER_API_KEY` in `oxd`'s environment (or in `.env` when running via
  `make`) for Ur sessions
- `git` for worktree sessions

## Quick start

Build Ox.app with `oxd` inside it, install it in `/Applications`, and open it:

```sh
make install
open /Applications/Ox.app
```

Opening Ox.app connects to the `oxd` serving the default socket, or starts the
`oxd` inside the app through your login shell, so it gets your `PATH` and other
environment. That `oxd` shows a menu bar item while it runs; its Quit stops it
and its sessions. Quitting Ox.app leaves `oxd` running. `make install` refuses
while the installed Ox.app or its `oxd` runs.

To develop Ox, run `oxd` and Ox.app built from the checkout:

```sh
make dev
```

This builds `oxd` and Ox.app and opens the app on that `oxd`. Quitting the app
leaves `oxd` and its sessions running. Press Enter in the `make dev` terminal,
or run `make restart`, to rebuild, restart whichever changed, and reopen the
app. Ctrl-C stops both. Every checkout's `make dev` keeps its configuration,
state, and socket under `.state/`, and the app uses that socket, so it runs
beside the installed Ox and other checkouts.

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

On the Mac that runs Ox, set [`iphone_port`](docs/configuration.md) to a free
port such as `17840` and restart `oxd`. In Tailscale on the same Mac, forward
that port privately using [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve#use-a-tcp-forwarder):

```sh
tailscale serve --bg --tcp=17840 tcp://127.0.0.1:17840
```

The standalone Tailscale app includes the CLI at
`/Applications/Tailscale.app/Contents/MacOS/Tailscale` if `tailscale` is
unavailable in your shell.

Use this setup on your own Mac and private tailnet. Anyone who can connect
through your Tailscale rules or through loopback on the Mac can control the
sessions. To stop the forwarding, run `tailscale serve --tcp=17840 off`.

Open `apple/Ox.xcodeproj` in Xcode, select your signing team and your iPhone,
and run the iPhone app. With Tailscale connected on the phone, enter the Mac's
Tailscale name or IP and the forwarded port in Ox.

## Files

[docs/configuration.md](docs/configuration.md) gives the configuration file's
location and fields. `oxd` keeps its other files in the XDG base directories,
beneath an `ox` directory, and each has a flag that chooses another path:

| File              | Default location                                                      | Flag         |
| ----------------- | --------------------------------------------------------------------- | ------------ |
| Database          | `$XDG_STATE_HOME/ox/ox.db` (`~/.local/state/ox/ox.db`)                | `-db`        |
| Ur conversations  | `$XDG_STATE_HOME/ox/ur/` (`~/.local/state/ox/ur/`)                    | `-ur`        |
| Socket            | `$XDG_RUNTIME_DIR/ox/oxd.sock`, or `oxd.sock` beside the database     | `-socket`    |
| Session worktrees | `$XDG_DATA_HOME/ox/worktrees/` (`~/.local/share/ox/worktrees/`)       | `-worktrees` |
| `oxd` log         | `$XDG_STATE_HOME/ox/oxd.log` (`~/.local/state/ox/oxd.log`)            |              |

Ox.app takes `--socket`. The `oxd` log is Ox.app's: the output of each `oxd`
it starts, appended across runs.

## Development

```sh
make build       # build the Go binaries into bin/
make test        # run linters, Go tests (with -race), and the dev runner's tests
make live        # run live tests against Claude Code (Haiku) and Ur (OpenRouter)
make docs        # format docs/ with dprint
make hooks       # install the git pre-commit hook
make mac         # build the macOS app into apple/build/Ox.app
make mac-test    # run the macOS app's tests
make install     # build Ox.app with oxd inside, into /Applications
```

`apple/iOS/test.py <simulator-id>` uses Xcode and an installed iPhone simulator
to check opening a session, adding a workspace, and writing a multiline
draft. It starts a disposable daemon without model credentials. Use
`xcrun simctl list devices` to find the simulator ID.

`make mac` and `make mac-test` need only the Command Line Tools. Ox.app is Ox's
UI, a client of `oxd`. It adds and removes workspaces, lists every workspace's
sessions, creates sessions, and pins, archives, and deletes them. It shows the
selected session's transcript, sends it prompts, stops it, changes its model,
effort, and permission mode, and answers its tool approvals and questions, from
buttons or the menu bar. It notifies you when a session asks while you are
elsewhere. It takes three flags, passed through `open`:

```sh
open -n -W apple/build/Ox.app --args --socket PATH             # dial oxd at PATH, and never start one
open -n -W apple/build/Ox.app --args --select ID               # select a session at launch
open -n -W apple/build/Ox.app --args --snapshot "$PWD/out.png" # write the window to a PNG once loaded, and quit
```

`open` launches Ox.app in front, so a snapshot shows the focused window. The
app runs from `/`, so paths are absolute.

## Documentation

- [docs/functional-requirements.md](docs/functional-requirements.md) — user-facing behavior
- [docs/architecture.md](docs/architecture.md) — package layout, concurrency, and Ox.app structure
- [docs/configuration.md](docs/configuration.md) — the configuration file
- [docs/orchestration.md](docs/orchestration.md) — running several sessions on one goal
- [docs/protocol.md](docs/protocol.md) — `oxd` JSON-RPC protocol and MCP tools
- [docs/harnesses/claude-code.md](docs/harnesses/claude-code.md) — observed Claude Code CLI behavior
- [AGENTS.md](AGENTS.md) — engineering conventions and workflow
