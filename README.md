# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in a web client for the
desktop and the iPhone. Sessions run locally on your Mac inside `oxd`, keeping
work alive after you close the page, and either device can drive them.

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
make run-dev            # run oxd built from this checkout, with state under .state/
make restart-dev        # rebuild and restart what changed in run-dev
make build-go           # build the web client and the Go binaries into bin/
make build-web          # build the web client into cmd/ox/web/dist
make test-go            # run linters and Go tests (with -race)
make lint-web           # lint and type-check the web client with Biome and TypeScript
make test-web           # run the web client's lint, unit, and Playwright tests
make profile-transcript # profile a fast reply at the end of a long transcript
make update-fixtures    # rewrite the client fixtures from what oxd serves, which make test-go checks
make test-live          # run live tests against Claude Code (Haiku), Ur (OpenRouter), and Pi (Haiku through opencode-go)
make lint-go            # run gofmt, go mod tidy, go fix, and golangci-lint checks
make format-go          # gofmt
make format-web         # format the web client with Biome
make format-docs        # format docs/ with dprint
make measure            # print size and complexity of every tracked Go file
make install-hooks      # install the git pre-commit hook
make compare            # set the web client beside its references, scene by scene (ONLY=, PLATFORM=desktop|phone)
```

## Developer documentation

- [docs/dev/architecture.md](docs/dev/architecture.md) — package layout,
  concurrency, and the client's structure
- [docs/dev/protocol.md](docs/dev/protocol.md) — `oxd` JSON-RPC protocol and MCP
  tools
- [docs/dev/shell-rules.md](docs/dev/shell-rules.md) — the static rules Auto
  checks shell commands against
- [docs/dev/harnesses/claude-code.md](docs/dev/harnesses/claude-code.md) —
  observed Claude Code CLI behavior
- [docs/dev/harnesses/pi.md](docs/dev/harnesses/pi.md) — observed Pi RPC
  behavior
- [docs/dev/documentation.md](docs/dev/documentation.md) — scenes, the stand-in
  `oxd`, [transcript profiling](docs/dev/documentation.md#profiling-long-transcripts)
  (artifacts in `.state/transcript-profile/`), and comparing the web client with its references
- [AGENTS.md](AGENTS.md) — instructions for agents
