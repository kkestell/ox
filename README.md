# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in a web client for the
desktop and the iPhone. Sessions run locally on your Mac inside `oxd`, keeping
work alive after you close the page, and either device can drive them.

## Running Ox

```sh
make install   # build Ox, install it, and run oxd and ox as launch agents
make run       # start the installed oxd and ox after Quit
```

Ox then starts at login and serves the web client at the configuration's
`web_address`, `localhost:7988` by default. Its menu bar item has **Show Ox**,
which opens the web client in the default browser, and
**Quit**, which stops `ox` and `oxd` until `make run` or the next login.
`make install` again installs the checkout's code and restarts both; run it when
no session is working. It signs each binary with the Keychain's `Apple
Development` code-signing identity, or the one `OX_SIGNING_IDENTITY` names, so
the Keychain access and privacy permissions granted to Ox last across installs. `oxd` and `ox` write the logs
[Files and storage](docs/storage.md#ox-files) lists.

## Reference

- [Configuration](docs/configuration.md) — `config.json`'s fields, defaults,
  and startup checks.
- [Files and storage](docs/storage.md) — XDG paths, Keychain items, and what
  archiving or deleting a session leaves behind.

## Development

```sh
make run-dev            # run oxd and ox built from this checkout, with state under .state/, and open Ox
make restart-dev        # rebuild and restart what changed in run-dev
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make test-go            # run linters and Go tests (with -race)
make lint-web           # lint and type-check the web client with Biome and TypeScript
make test-web           # run the web client's lint, unit, and Playwright tests
make profile-web        # check desktop interaction budgets in Chromium and installed Safari (Mac)
make profile-transcript # diagnose a fast reply at the end of a long transcript
make update-fixtures    # rewrite the client fixtures from what oxd serves, which make test-go checks
make test-live          # run live tests against Claude Code (Haiku), Ur (OpenRouter), and Pi (Haiku through opencode-go)
make lint-go            # run gofmt, go mod tidy, go fix, and golangci-lint checks
make format-go          # gofmt
make format-web         # format the web client with Biome
make format-docs        # format docs/ with dprint
make measure            # print size and complexity of every tracked Go file
make install-hooks      # install the git pre-commit hook
make install-skills     # copy the checkout's skills in skills/ into Ox's skills directory, replacing installed copies
make screenshots        # capture the web client in every scene, light and dark (ONLY=, PLATFORM=desktop|phone)
```

## Developer documentation

- [docs/dev/architecture.md](docs/dev/architecture.md) — processes,
  boundaries, and state owners
- [docs/dev/web-client.md](docs/dev/web-client.md) — the web client's structure
  and conventions
- [docs/dev/protocol.md](docs/dev/protocol.md) — `oxd` JSON-RPC protocol and MCP
  tools
- [docs/dev/shell-rules.md](docs/dev/shell-rules.md) — the static rules Auto
  checks shell commands against
- [docs/dev/harnesses/claude-code.md](docs/dev/harnesses/claude-code.md) —
  observed Claude Code CLI behavior
- [docs/dev/harnesses/pi.md](docs/dev/harnesses/pi.md) — observed Pi RPC
  behavior
- [docs/dev/documentation.md](docs/dev/documentation.md) — scenes, the stand-in
  `oxd`, screenshots, the iOS Simulator, and performance checks
- [AGENTS.md](AGENTS.md) — instructions for agents
