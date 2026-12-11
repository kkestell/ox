# Contributing to Ox

This page is for people building or changing Ox. To use it, follow
[Install Ox](docs/installation.md).

## Run a development copy

You need macOS, Git, the Go version in [go.mod](go.mod), Node 26, Python 3,
[dprint](https://dprint.dev), which the pre-commit hook runs on every commit,
and Claude Code signed in, which the built-in configuration requires. Live tests
and Ur sessions under `make run-dev` read `OPENROUTER_API_KEY` from `.env` in
the main checkout.

1. Clone the repository, enter it, and install the pre-commit hook:

   ```sh
   git clone https://github.com/kkestell/ox.git
   cd ox
   make install-hooks
   ```

2. Start a development copy:

   ```sh
   make run-dev
   ```

   It builds `oxd` and `ox` from the checkout, keeps their configuration and
   state under `.state/`, and opens Ox in the default browser. When the
   development database has no workspaces, it registers the checkout and its
   `cmd/ox/web` directory as workspaces, without starting any sessions. Existing
   workspaces and sessions are preserved. It runs beside the installed Ox without
   touching it.

3. After a change, run `make restart-dev`, or press **Enter** in the terminal
   running `make run-dev`, to rebuild and restart what changed.

`make install` replaces the installed Ox with this checkout's code and restarts
it. It signs the binaries with the identity
[Code signing](docs/installation.md#code-signing) describes.

## Validate a change

- **Go:** `make test-go` runs the linters and the Go tests with the race
  detector.
- **Web client:** `make test-web` runs its lint, unit tests, and Playwright
  tests. `make test-web-unit` runs the unit tests alone. `make screenshots`
  captures the client in every scene, light and dark, for checking how it looks.
- **Documentation:** `make format-docs` formats `docs/`; the pre-commit hook
  refuses unformatted documents.
- **Harnesses:** `make test-live` drives real Claude Code, Ur, and Pi through
  `oxd`.

On macOS, the Go, web, and live suites run one at a time across every checkout
on the machine: each waits for the lock in
`~/.local/state/ox/test.lock` that `scripts/one-at-a-time.sh` holds.

On every pull request, CI checks the documentation's formatting and runs
`make test-go`, `make lint-web`, and `make test-web-unit` on Linux. On macOS,
CI builds, vets, and tests the Go code.

## Make targets

```sh
make run-dev            # run oxd and ox built from this checkout, with state under .state/, and open Ox
make restart-dev        # rebuild and restart what changed in run-dev
make install            # build Ox, install it, and run oxd and ox as launch agents
make run                # start the installed oxd and ox after Quit
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make test-go            # run linters and Go tests (with -race)
make lint-web           # lint and type-check the web client with Biome and TypeScript
make test-web           # run the web client's lint, unit, and Playwright tests
make test-web-unit      # run the web client's Vitest unit tests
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

## Find your way around

| Goal | Read |
| --- | --- |
| Understand the processes, boundaries, and state owners | [Architecture](docs/dev/architecture.md) |
| Change the web client | [Web client](docs/dev/web-client.md) |
| Change what `oxd` serves or the tools agents call | [Protocol](docs/dev/protocol.md) |
| Change how Auto judges shell commands | [Shell rules](docs/dev/shell-rules.md) |
| Change how Ox drives Claude Code or Pi | [Claude Code](docs/dev/harnesses/claude-code.md), [Pi](docs/dev/harnesses/pi.md) |
| Change scenes or screenshots | [Scenes and screenshots](docs/dev/documentation.md) |
| Check or diagnose web performance | [Web performance](docs/dev/web-performance.md) |
| Follow the project's rules for code, tests, and docs | [AGENTS.md](AGENTS.md) |

Discuss bugs and proposed features in
[GitHub Issues](https://github.com/kkestell/ox/issues).
