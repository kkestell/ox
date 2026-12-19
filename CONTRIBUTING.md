# Contributing to Ox

## Run a development copy

You need macOS, Git, the Go version in [go.mod](go.mod), Python 3,
[dprint](https://dprint.dev), which the pre-commit hook runs on every commit,
and Claude Code signed in, which the built-in configuration requires. Auto's
decision model reads `OPENROUTER_API_KEY` from `.env` in the main checkout
under `make run-dev` and `make test-live`.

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

   It builds and runs `oxd` from the checkout, using `.state/oxd.sock` and
   keeping configuration and state under `.state/`. When the development
   database has no workspaces, it registers the checkout without starting any
   sessions. It runs beside the installed Ox without touching it.

3. After a Go change, run `make restart-dev` in another terminal in the same
   checkout. Watch the original terminal for the build result. A failed build
   leaves the previous daemon running. Press Control-C in the original
   terminal to stop it.

`make install` replaces the installed binaries with this checkout's code and
starts or restarts the `oxd` launch agent.

## Validate a change

- **Go:** `make test-go` runs the linters and the Go tests with the race
  detector.
- **Documentation:** `make format-docs` formats `docs/`; the pre-commit hook
  refuses unformatted documents.
- **Harnesses:** `make test-live` makes real provider requests. Set up
  Claude Code, Pi, and `agy` on `PATH` and supply `OPENROUTER_API_KEY` for the
  Decisions API. The tests check the
  built-in Claude catalog and use Haiku 5.5. Pi needs access to
  `opencode-go/claude-haiku-5-5` at `low`, or set `OX_LIVE_PI_MODEL` to an
  available `provider/model` with that level. Check `agy models` for
  `gemini-4-hydrogen-low`. `INCONCLUSIVE` skips
  mark scenarios where the model did not supply a needed tool call. They do
  not count as coverage of that scenario; observed Ox failures still fail.

On macOS, the Go and live suites run one at a time across every checkout
on the machine: each waits for the lock in
`~/.local/state/ox/test.lock` that `scripts/one-at-a-time.sh` holds.

## Commits and releases

`main` is the only branch. Commit to it and push; there are no pull requests.

CI runs on every push to `main`. On Linux it checks documentation formatting
and runs `make test-go`. On macOS it builds, vets, and race-tests the Go code.
Live harness tests run separately.

For a versioned release, tag a commit on `main` whose CI passed with the chosen
version:

```sh
git fetch origin main
git tag -a vX.Y.Z origin/main -m 'Release vX.Y.Z'
git push origin vX.Y.Z
```

## Make targets

```sh
make run-dev            # run oxd built from this checkout, with state under .state/
make restart-dev        # rebuild Go changes and restart the dev oxd
make install            # build and install the Go binaries and run oxd as a launch agent
make run                # start the installed oxd after Quit
make build-go           # build the Go binaries into bin/
make test-go            # run linters and Go tests (with -race)
make update-fixtures    # rewrite the client fixtures from what oxd serves, which make test-go checks
make test-live          # exercise real harnesses and OpenRouter Decisions (see Validate a change)
make lint-go            # run gofmt, go mod tidy, go fix, and golangci-lint checks
make format-go          # gofmt
make format-docs        # format docs/ with dprint
make measure            # print size and complexity of every tracked Go file
make install-hooks      # install the git pre-commit hook
make install-skills     # copy the checkout's skills in skills/ into Ox's skills directory, replacing installed copies
```

## Find your way around

| Goal | Read |
| --- | --- |
| Understand the processes, boundaries, and state owners | [Architecture](docs/dev/architecture.md) |
| Change what `oxd` serves to clients | [Daemon protocol](docs/dev/protocol.md) |
| Change the tools agents call | [Ox MCP tools](docs/dev/mcp-tools.md) |
| Change how Auto judges shell commands | [Shell rules](docs/dev/shell-rules.md) |
| Measure Auto against recorded Bash calls | [Evaluate Auto](docs/dev/autoeval.md) |
| Change how Ox drives Claude Code, Pi, or `agy` | [Claude Code](docs/dev/harnesses/claude-code.md), [Pi](docs/dev/harnesses/pi.md), [Antigravity CLI](docs/dev/harnesses/antigravity.md) |
| Follow the project's rules for code, tests, and docs | [AGENTS.md](AGENTS.md) |

Discuss bugs and proposed features in
[GitHub Issues](https://github.com/kkestell/ox/issues).
