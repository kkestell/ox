# Ox

Ox puts all your coding agent work in one place. Every project, every harness,
every model, in one interface that works the same way whichever agent is behind
it. You think about the work, not the tools.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img src="docs/images/hero-light.png" alt="Ox with sessions across three workspaces: a working Claude session with two child sessions, one reporting back, a parked session, a session waiting on approval, and an archived session, beside the transcript and an open file">
</picture>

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
- Approve tool calls, answer questions, send follow-up prompts mid-turn, and
  browse each session's files and changes beside its transcript.
- Keep an eye on your open pull requests and review requests, across every
  GitHub account you're signed in to.
- Keep sessions running after you close the browser. Transcripts survive
  restarts, and idle sessions park and resume automatically.
- Stay in sync across every open tab, or serve the UI over Tailscale to check
  in and approve work from your phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-phone-dark.png">
  <img src="docs/images/hero-phone-light.png" width="300" alt="Ox on a phone, showing a Claude session asking to run a Bash command">
</picture>

See [docs/functional-requirements.md](docs/functional-requirements.md) for the
full behavior Ox guarantees.

## Requirements

- Go (see `go.mod` for the version)
- Node.js and npm (for building the web UI)
- Claude Code (`claude` on `PATH`) for Claude sessions
- `OPENROUTER_API_KEY` in `oxd`'s environment (or in `.env` when running via
  `make`) for Ur sessions
- `git` for worktree sessions

## Quick start

Run `oxd` and `ox` together in development mode:

```sh
make dev
```

This builds the web UI and Go binaries into `bin/` and serves the UI at the
configured [`web_address`](docs/configuration.md), printing its URL. Press Enter
in the `make dev` terminal, or run `make restart`, to rebuild and restart
whichever binary changed. In a linked git worktree, `make dev` keeps its
configuration, state, and socket under `.state/` and serves on a free port.

To build and run the binaries directly:

```sh
make build
bin/oxd   # in one terminal
bin/ox    # in another terminal
```

`oxd` requires `ox-mcp` and `ur` in the same directory. Run `bin/oxd -help` or
`bin/ox -help` for their flags.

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

`ox` takes the same `-socket` flag.

## Development

```sh
make build       # build the web UI and Go binaries into bin/
make test        # run linters, Go tests (with -race), and web unit tests
make e2e         # run Playwright end-to-end tests against the fake harness
make live        # run live tests against Claude Code (Haiku) and Ur (OpenRouter)
make screenshots # capture the README's screenshots from docs/screenshots/hero.json
make docs        # format docs/ with dprint
make hooks       # install the git pre-commit hook
make mac         # build the macOS app into macos/build/Ox.app
make mac-test    # run the macOS app's tests
```

`make mac` and `make mac-test` need only the Command Line Tools. Ox.app is a
client of `oxd`: it lists every workspace's sessions, shows the selected
session's transcript, sends it prompts, stops it, changes its model, effort,
and permission mode, and answers its tool approvals and questions, from buttons
or the menu bar. It notifies you when a session asks while you are elsewhere.
It takes three flags, passed through `open`:

```sh
open -n -W macos/build/Ox.app --args --socket PATH             # oxd's socket, instead of the default
open -n -W macos/build/Ox.app --args --select ID               # select a session at launch
open -n -W macos/build/Ox.app --args --snapshot "$PWD/out.png" # write the window to a PNG once loaded, and quit
```

`open` launches Ox.app in front, so a snapshot shows the focused window. The
app runs from `/`, so paths are absolute.

## Documentation

- [docs/functional-requirements.md](docs/functional-requirements.md) — user-facing behavior
- [docs/architecture.md](docs/architecture.md) — package layout, concurrency, and web UI structure
- [docs/configuration.md](docs/configuration.md) — the configuration file
- [docs/orchestration.md](docs/orchestration.md) — running several sessions on one goal
- [docs/protocol.md](docs/protocol.md) — `oxd` JSON-RPC protocol and MCP tools
- [docs/harnesses/claude-code.md](docs/harnesses/claude-code.md) — observed Claude Code CLI behavior
- [AGENTS.md](AGENTS.md) — engineering conventions and workflow
