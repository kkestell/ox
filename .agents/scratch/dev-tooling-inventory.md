# Dev tooling, test helpers, and infrastructure

## Build, run, and format (Makefile + scripts/)

**`Makefile`** targets: `run-dev`, `restart-dev`, `install`, `build-go`, `build-dev`, `test-go`, `test-live`, `lint-go`, `format-go`, `format-docs`, `update-fixtures`, `install-hooks`, `install-skills`.

- `scripts/dev.py` — runs `oxd` with per-checkout state under `.state/`; `SIGUSR2` rebuilds and restarts it.
- `.githooks/pre-commit` — runs `dprint check` on docs.
- `.github/workflows/ci.yml` — Linux: docs formatting and `make test-go`; macOS: Go build, vet, and race tests.

## Test harnesses, fakes, and helpers (Go)

- `internal/fake` — fake agent harness: scripted turns, streaming, approval prompts, usage/context reports, background tasks, controllable pacing.
- `internal/server/client_test.go` — in-process server/client test harness: `newServer` (echo titler, fake harness), `fakeServer`, JSON-RPC message matcher/client with expiry and backlog.
- `internal/server/testdata/fixtures/*.jsonl` — recorded protocol fixtures (approvals, configured, create, get, harness, list, stream, tools) enforced by `TestFixtures` and refreshed via `make update-fixtures`.
- `internal/server/live*_test.go` — `make test-live` real-harness suites (`OX_LIVE=1`, `INCONCLUSIVE` skips).
- `internal/autocheck/autochecktest` — stand-in Decisions API (scores, fails, holds requests; inspectable request channel).
- `internal/pairing/pairingtest` — client side of pairing/TLS proof for oxd pairing tests.

## Auto / evaluation

- `internal/autocheck` + `cmd/autoeval` — Auto's shell-command judgment: rules, route, model, Git/HTTP checks, `autoeval` runner measuring against recorded Bash calls.

## Apple (Swift/UI tests)

- `apple/Tests/OxKitTests/` — Swift unit tests and JSONL fixtures.
- `apple/UITests/`, `apple/macOS/Tests/`, `apple/iOS/Tests/` — shared and platform-specific UI test source.
- `apple/build.sh`, `apple/iOS/install.py` — Mac bundle build and iPhone install.

## Docs and references

- `docs/harnesses/` — harness research.
- `skills/ox-watch/SKILL.md` — session-watching skill installed by `make install-skills`.
- `dprint.json`, `.golangci.yml` — formatter/linter configuration.

## Not dev tooling

- `.agents/` (plans/reviews/scratch), `bin/` (built binaries), `.state/` (local artifacts).
