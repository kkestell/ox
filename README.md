# Ox

Ox runs coding agent sessions for every project, harness, and model in one
native app for Mac and iPhone. Sessions run on the Mac, and either device can
drive them.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
    <img src="docs/images/hero-light.png" alt="Ox on the Mac" height="480">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-ios-dark.png">
    <img src="docs/images/hero-ios-light.png" alt="Ox on iPhone" height="480">
  </picture>
</p>

## Files

| File              | Default location                                                      | Flag         |
| ----------------- | --------------------------------------------------------------------- | ------------ |
| Configuration     | `$XDG_CONFIG_HOME/ox/config.json` (`~/.config/ox/config.json`)        | `-config`    |
| Skills            | `$XDG_CONFIG_HOME/ox/skills/` (`~/.config/ox/skills/`)                |              |
| Database          | `$XDG_STATE_HOME/ox/ox.db` (`~/.local/state/ox/ox.db`)                | `-db`        |
| Ur conversations  | `$XDG_STATE_HOME/ox/ur/` (`~/.local/state/ox/ur/`)                    | `-ur`        |
| iPhone pairing    | `$XDG_STATE_HOME/ox/pairing.json` (`~/.local/state/ox/pairing.json`)  | `-pairing`   |
| Socket            | `$XDG_RUNTIME_DIR/ox/oxd.sock`, or `$XDG_STATE_HOME/ox/oxd.sock` (`~/.local/state/ox/oxd.sock`) when `XDG_RUNTIME_DIR` is unset | `-socket` |
| Session worktrees | `$XDG_DATA_HOME/ox/worktrees/` (`~/.local/share/ox/worktrees/`)       | `-worktrees` |
| Claude's plugin   | `$XDG_DATA_HOME/ox/plugin/` (`~/.local/share/ox/plugin/`)             | `-plugin`    |
| Pi's extension    | `$XDG_DATA_HOME/ox/pi/ox.js` (`~/.local/share/ox/pi/ox.js`)           | `-pi`        |
| `oxd` log         | `$XDG_STATE_HOME/ox/oxd.log` (`~/.local/state/ox/oxd.log`)            |              |
| Drafts            | `$XDG_STATE_HOME/ox/drafts/` (`~/.local/state/ox/drafts/`)            |              |

The iPhone pairing is the certificate and secret an
[iPhone pairs with](docs/dev/protocol.md#iphone-pairing), which `oxd` makes when
`iphone_port` is first configured. The `oxd` log is Ox.app's: the output of each `oxd` it starts, appended
across runs. The drafts folder holds Ox.app's unsent new-session drafts for the
`oxd` at the default socket; with `--socket`, Ox.app keeps them in `drafts`
beside that socket.

## Development

```sh
make run-dev            # run oxd and Ox.app built from this checkout, with state under .state/, and the iPhone app
                        # in a new simulator device when .state/config.json sets iphone_port
make restart-dev        # rebuild and restart what changed in run-dev
make build-go           # build the Go binaries into bin/
make build-mac          # build the macOS app into apple/build/Ox.app
make build-mac-release  # build Ox.app with oxd, ox-mcp, and ur inside, into apple/build/Ox.app
make build-ios          # build the iPhone app for Simulator
make test-go            # run linters and Go tests (with -race)
make test-kit           # run the tests of OxKit, the logic the Mac and iPhone apps share
make update-fixtures    # rewrite OxKit's protocol fixtures from what oxd serves, which make test-go checks
make test-live          # run live tests against Claude Code (Haiku), Ur (OpenRouter), and Pi (Haiku through opencode-go)
make test-mac-ui        # run the macOS app's UI tests, which take over the screen (ONLY=Class or Class/testName)
make test-ios-ui        # run the iPhone UI tests on a disposable simulator, each against its own daemon (ONLY=Class or Class/testName)
make lint-go            # run gofmt, go mod tidy, go fix, and golangci-lint checks
make format-go          # gofmt
make format-docs        # format docs/ with dprint
make measure            # print size and complexity of every tracked Go and Swift file
make install-mac        # build the release Ox.app, check that it opens, and install it into /Applications
make install-iphone     # build the iPhone app in Release and install it on a paired iPhone (IPHONE=udid)
make install-hooks      # install the git pre-commit hook
make screenshots        # capture light and dark documentation screenshots into docs/images/ (ONLY=, PLATFORM=, SIMULATOR=)
```

The screenshots show synthetic workspaces, nested sessions, and a transcript
served by a stand-in `oxd`.

Ox.app reads two flags, passed through `open`:

```sh
open -n -W apple/build/Ox.app --args --socket PATH -select ID
# --socket PATH  dial oxd at PATH, and never start one
# -select ID     open on session ID
```

## Documentation

- [docs/configuration.md](docs/configuration.md) — the configuration file
- [docs/dev/architecture.md](docs/dev/architecture.md) — package layout, concurrency, and Ox.app structure
- [docs/dev/protocol.md](docs/dev/protocol.md) — `oxd` JSON-RPC protocol and MCP tools
- [docs/dev/shell-rules.md](docs/dev/shell-rules.md) — the rules Auto checks shell commands against
- [docs/dev/harnesses/claude-code.md](docs/dev/harnesses/claude-code.md) — observed Claude Code CLI behavior
- [docs/dev/harnesses/pi.md](docs/dev/harnesses/pi.md) — observed Pi RPC behavior
- [AGENTS.md](AGENTS.md) — instructions for agents
