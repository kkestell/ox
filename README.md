# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in one native app for Mac
and iPhone, and in a web client. Sessions run locally on your Mac inside
`oxd`—keeping work alive after you close the app—and any of them can drive
them.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
    <img src="docs/images/hero-light.png" alt="Ox on the Mac showing workspaces, nested sessions, a formatted transcript with code and tool rows, and the composer" height="460">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-ios-dark.png">
    <img src="docs/images/hero-ios-light.png" alt="Ox on iPhone showing a live session transcript and composer" height="460">
  </picture>
</p>

## Start here

Browse the [documentation index](docs/index.md) for all user and developer docs.

1. [Install Ox](docs/installation.md) on your Mac (and optionally your iPhone).
2. Follow [Your first session](docs/getting-started.md) to explore a project
   without changing files.

## How-to guides

- [Manage sessions](docs/usage.md) — add workspaces, start drafts, switch models
  and effort, attach images, use skills, and organize the sidebar.
- [Permissions and Auto mode](docs/permissions.md) — choose Manual, Auto, or
  YOLO, answer tool approvals, and reply to agent questions.
- [Work with a team and worktrees](docs/teamwork.md) — delegate to child
  sessions, isolate edits in Git worktrees, and use bundled orchestration
  skills.
- [Inspect files and changes](docs/files.md) — browse the file tree, check Git
  status and line counts, and preview syntax-highlighted files.
- [Use Ox on iPhone](docs/iphone.md) — pair over your local network or Tailscale
  and drive sessions from your phone.
- [Use Ox in a browser](docs/web.md) — serve the web client with `ox` and open
  it on this Mac or over Tailscale.
- [Troubleshoot Ox](docs/troubleshooting.md) — read `oxd.log` and fix startup,
  harness, pairing, and worktree errors.

## Reference

- [Configuration](docs/configuration.md) — `config.json`, model catalogs,
  defaults, startup checks, and `iphone_port`.
- [Harness differences](docs/harness-support.md) — Claude Code, Ur, and Pi
  capabilities and requirements.
- [Interface reference](docs/interface.md) — keyboard shortcuts, sidebar states,
  composer limits, and status indicators.
- [Files and storage](docs/storage.md) — XDG paths, Keychain items, and worktree
  cleanup rules.

## Explanation

- [Sessions, context, and worktrees](docs/introduction.md) — how conversations,
  nested children, shared checkouts, and worktrees relate.
- [What keeps running when you leave](docs/lifecycle.md) — `oxd`, the menu bar
  item, auto-parking, and archiving.

## Development

```sh
make run-dev            # run oxd, the ox web relay, and Ox.app built from this checkout, with state under .state/,
                        # and the iPhone app in a new simulator device when .state/config.json sets iphone_port
make restart-dev        # rebuild and restart what changed in run-dev
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make build-mac          # build the macOS app into apple/build/Ox.app
make build-mac-release  # build Ox.app with oxd, ox-mcp, and ur inside, into apple/build/Ox.app
make build-ios          # build the iPhone app for Simulator
make test-go            # run linters and Go tests (with -race)
make test-kit           # run the tests of OxKit, the logic the Mac and iPhone apps share
make test-web           # lint the web client and run its Node unit tests
make test-web-e2e       # run the web client's Playwright specs in headless Chromium (ONLY=spec or -g pattern)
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
make screenshots        # capture light and dark documentation screenshots into docs/images/ (ONLY=, PLATFORM=, SIMULATOR=)
```

`Ox.app` reads two launch flags when started directly:

```sh
open -n -W apple/build/Ox.app --args --socket PATH -select ID
# --socket PATH  dial oxd at PATH, and never start one
# -select ID     open on session ID
```

## Developer documentation

- [docs/dev/architecture.md](docs/dev/architecture.md) — package layout,
  concurrency, the web relay and client, and Ox.app structure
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
