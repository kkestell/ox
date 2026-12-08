# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in one native app for Mac
and iPhone. Sessions run locally on your Mac inside `oxd`—keeping work alive
after you close the app—and either device can drive them.

## Reference

- [Configuration](docs/configuration.md) — `config.json`, model catalogs,
  defaults, startup checks, and `iphone_port`.
- [Files and storage](docs/storage.md) — XDG paths, Keychain items, and worktree
  cleanup rules.

## Development

```sh
make run-dev            # run oxd and Ox.app built from this checkout, with state under .state/, and the iPhone app
                        # in a new simulator device when .state/config.json sets iphone_port
make restart-dev        # rebuild and restart what changed in run-dev
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make build-mac          # build the macOS app into apple/build/Ox.app
make build-mac-release  # build Ox.app with oxd, ox-mcp, and ur inside, into apple/build/Ox.app
make build-ios          # build the iPhone app for Simulator
make test-go            # run linters and Go tests (with -race)
make test-kit           # run the tests of OxKit, the logic the Mac and iPhone apps share
make test-web           # lint the web client and run its Node unit tests
make bench-web          # measure web streaming, scrolling, and bundle size (ONLY=prefix)
make update-fixtures    # rewrite OxKit's protocol fixtures from what oxd serves, which make test-go checks
make test-live          # run live tests against Claude Code (Haiku), Ur (OpenRouter), and Pi (Haiku through opencode-go)
make test-mac-ui        # run the macOS app's UI tests, which take over the screen (ONLY=Class or Class/testName)
make test-ios-ui        # run the iPhone UI tests on a disposable simulator, each against its own daemon (ONLY=Class or Class/testName)
make lint-go            # run gofmt, go mod tidy, go fix, and golangci-lint checks
make format-go          # gofmt
make format-web         # format the web client with Biome
make format-docs        # format docs/ with dprint
make measure            # print size and complexity of every tracked Go and Swift file
make install-mac        # build the release Ox.app, check that it opens, and install it into /Applications
make install-iphone     # build the iPhone app in Release and install it on a paired iPhone (IPHONE=udid)
make install-hooks      # install the git pre-commit hook
make compare            # set the web client beside its references, scene by scene (ONLY=, PLATFORM=desktop|phone)
```

`Ox.app` reads two launch flags when started directly:

```sh
open -n -W apple/build/Ox.app --args --socket PATH -select ID
# --socket PATH  dial oxd at PATH, and never start one
# -select ID     open on session ID
```

## Developer documentation

- [docs/dev/architecture.md](docs/dev/architecture.md) — package layout,
  concurrency, and Ox.app structure
- [docs/dev/protocol.md](docs/dev/protocol.md) — `oxd` JSON-RPC protocol and MCP
  tools
- [docs/dev/shell-rules.md](docs/dev/shell-rules.md) — the static rules Auto
  checks shell commands against
- [docs/dev/harnesses/claude-code.md](docs/dev/harnesses/claude-code.md) —
  observed Claude Code CLI behavior
- [docs/dev/harnesses/pi.md](docs/dev/harnesses/pi.md) — observed Pi RPC
  behavior
- [docs/dev/documentation.md](docs/dev/documentation.md) — writing guides and
  regenerating screenshots
- [AGENTS.md](AGENTS.md) — instructions for agents
