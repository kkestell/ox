# Contributing to Ox

This page is for people building or changing Ox. To use it, follow
[Install Ox](docs/installation.md).

## Run a development copy

You need macOS, Git, the Go version in [go.mod](go.mod), Node 26, Python 3,
[dprint](https://dprint.dev), which the pre-commit hook runs on every commit,
and Claude Code signed in, which the built-in configuration requires. Auto's
decision model reads `OPENROUTER_API_KEY` from `.env` in the main checkout
under `make run-dev` and `make test-live`.

1. Clone the repository, enter it, and install the pre-commit hook:

   ```sh
   git clone --branch dev https://github.com/kkestell/ox.git
   cd ox
   make install-hooks
   ```

2. Start a development copy. If Tailscale is connected, anyone who can reach
   its [tailnet address and port](docs/installation.md#reach-ox-from-another-device)
   can use the development copy without signing in.

   ```sh
   make run-dev
   ```

   It builds `oxd` and `ox` from the checkout, keeps their configuration and
   state under `.state/`, and prints Ox's URL. When the
   development database has no workspaces, it registers the checkout and its
   `cmd/ox/web` directory as workspaces, without starting any sessions. Existing
   workspaces and sessions are preserved. It runs beside the installed Ox without
   touching it.

3. Open the URL printed by `make run-dev`. Edits in this checkout's `cmd/ox/web`
   appear in every open preview without a restart. CSS updates in place; React
   preserves component state when Fast Refresh can, and otherwise reloads the
   page. Other checkouts and the installed Ox are unaffected.

   While Tailscale is connected, `make run-dev` also serves Ox on this Mac's
   Tailscale address. It sets [`tailscale_ip` and `tailscale_port`](docs/configuration.md#fields)
   in this checkout's `.state/config.json`, choosing a free port the first time
   and keeping it, so each checkout's phone URL stays the same across restarts.
   Open the printed Tailscale URL on the phone; it serves both the UI and its
   live updates.

4. After a Go change, run `make restart-dev` in another terminal in the same
   checkout. Watch the original terminal for the build result and the relay's
   URLs. The command only signals the running stack; a failed build leaves
   the previous binaries running. Press Control-C in the original terminal to
   stop the stack.

`make install` replaces the installed Ox with this checkout's code and restarts
it. It signs the binaries with the identity
[Code signing](docs/installation.md#code-signing) describes.

## Validate a change

- **Go:** `make test-go` runs the linters and the Go tests with the race
  detector.
- **Web client:** `make test-web` runs its lint, unit tests, and Playwright
  tests. The browser tests run against isolated [Ox scenes](docs/dev/documentation.md)
  without a live model. Tests and captures that generate images need ImageMagick
  (`magick`). `make test-web-unit` runs the unit tests alone. `make screenshots`
  captures the client in every scene, light and dark, for checking how it looks.
- **Documentation:** `make format-docs` formats `docs/`; the pre-commit hook
  refuses unformatted documents.
- **Harnesses:** `make test-live` makes real provider requests. Set up
  [all three harnesses](docs/harness-support.md#requirements) on `PATH` and
  supply `OPENROUTER_API_KEY` for the Decisions API. The tests check the
  built-in Claude catalog and use Haiku 5.5. Pi needs access to
  `opencode-go/claude-haiku-5-5` at `low`, or set `OX_LIVE_PI_MODEL` to an
  available `provider/model` with that level. Check `agy models` for
  `gemini-4-hydrogen-low` and `gemini-pro-orchestrator-argon`. The tests switch
  to Argon to exercise a model without effort levels. `INCONCLUSIVE` skips
  mark scenarios where the model did not supply a needed tool call. They do
  not count as coverage of that scenario; observed Ox failures still fail.

On macOS, the Go, web, and live suites run one at a time across every checkout
on the machine: each waits for the lock in
`~/.local/state/ox/test.lock` that `scripts/one-at-a-time.sh` holds.

## Branches and releases

`main` is GitHub's default branch and the stable installation branch. `dev` is
the development branch. Branch from `origin/dev` and explicitly target `dev`
for development pull requests (`gh pr create --base dev`). Squash-merge after
the Linux development CI check passes: Go and documentation formatting, and
the web client's Biome checks. The check does not build or run tests, and does
not require a rebase after unrelated changes land.

To promote `dev` to `main`, open a pull request:

```sh
gh pr create --base main --head dev --title 'Merge dev into main'
```

Release CI checks documentation formatting and runs `make test-go` on Linux.
On macOS it builds, vets, and race-tests the Go code and runs the full
`make test-web` suite, including Playwright. Both jobs must pass. Live harness
tests run separately.

After Release CI passes, merge with a merge commit (`gh pr merge --merge`),
not a squash, so the next promotion contains only changes since the last one.
For a versioned release, title the pull request `Release vX.Y.Z` and tag the
resulting commit on `main` with the chosen version after merging:

```sh
git fetch origin main
git tag -a vX.Y.Z origin/main -m 'Release vX.Y.Z'
git push origin vX.Y.Z
```

Continue developing on `dev`.

## Make targets

```sh
make run-dev            # run oxd and ox built from this checkout, with state under .state/
make restart-dev        # rebuild Go changes and restart the dev oxd and ox
make install            # build Ox, install it, and run oxd and ox as launch agents
make run                # start the installed oxd and ox after Quit
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make test-go            # run linters and Go tests (with -race)
make lint-web           # lint and type-check the web client with Biome and TypeScript
make test-web           # run the web client's lint, unit, and Playwright tests
make test-web-unit      # run the web client's Vitest unit tests
make update-fixtures    # rewrite the client fixtures from what oxd serves, which make test-go checks
make test-live          # exercise real harnesses and OpenRouter Decisions (see Validate a change)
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
| Change what `oxd` serves to clients | [Daemon protocol](docs/dev/protocol.md) |
| Change the tools agents call | [Ox MCP tools](docs/dev/mcp-tools.md) |
| Change how Auto judges shell commands | [Shell rules](docs/dev/shell-rules.md) |
| Measure Auto against recorded Bash calls | [Evaluate Auto](docs/dev/autoeval.md) |
| Change how Ox drives Claude Code, Pi, or `agy` | [Claude Code](docs/dev/harnesses/claude-code.md), [Pi](docs/dev/harnesses/pi.md), [Antigravity CLI](docs/dev/harnesses/antigravity.md) |
| Change scenes or screenshots | [Scenes and screenshots](docs/dev/documentation.md) |
| Follow the project's rules for code, tests, and docs | [AGENTS.md](AGENTS.md) |

Discuss bugs and proposed features in
[GitHub Issues](https://github.com/kkestell/ox/issues).
