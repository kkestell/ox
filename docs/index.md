# Ox documentation

Start with installation and your first session, open a guide for a specific
task, or browse the user and developer references below.

## Start here

- [Install Ox](installation.md) — build and install Ox on Mac and iPhone, and
  connect your harnesses.
- [Your first session](getting-started.md) — explore a project read-only,
  inspect files, and return to the conversation.

## How-to guides

- [Manage sessions](usage.md) — add workspaces, start drafts, switch models and
  effort, attach images, use skills, and organize the sidebar.
- [Permissions and Auto mode](permissions.md) — choose Manual, Auto, or YOLO,
  answer tool approvals, and reply to agent questions.
- [Work with a team and worktrees](teamwork.md) — delegate to child sessions,
  isolate edits in Git worktrees, supply ignored files, and install bundled
  orchestration skills.
- [Inspect files and changes](files.md) — browse a session's file tree, read Git
  status and line counts, and preview source files.
- [Use Ox on iPhone](iphone.md) — enable `iphone_port`, pair over your local
  network or Tailscale, and drive sessions from your phone.
- [Use Ox in a browser](web.md) — serve the web client with `ox` and open it on
  this Mac or over Tailscale.
- [Troubleshoot Ox](troubleshooting.md) — read `oxd.log` and resolve startup,
  harness, pairing, and worktree errors.

## Reference

- [Configuration](configuration.md) — `config.json`, model catalogs, defaults,
  startup checks, `iphone_port`, and the web client's addresses.
- [Harness differences](harness-support.md) — requirements and capabilities
  across Claude Code, Ur, and Pi.
- [Interface reference](interface.md) — keyboard shortcuts, sidebar states,
  composer limits, usage indicators, and notifications.
- [Files and storage](storage.md) — XDG paths, Keychain items, native
  conversations, and worktree cleanup rules.

## Explanation

- [Sessions, context, and worktrees](introduction.md) — how conversations,
  nested children, shared checkouts, and Git worktrees relate.
- [What keeps running when you leave](lifecycle.md) — `oxd`, the menu bar item,
  auto-parking, and archiving.

## Developer documentation

These pages are for building and changing Ox, not prerequisites for using the
app.

- [Development](../README.md#development) — local builds, dev stack, and test
  targets.
- [Project instructions](../AGENTS.md) — engineering rules, testing policy, and
  documentation ownership.
- [Architecture](dev/architecture.md) — components, package layout, concurrency,
  the web relay and client, and Ox.app structure.
- [Protocol](dev/protocol.md) — `oxd` JSON-RPC protocol, session updates, iPhone
  pairing, and MCP tools.
- [Auto shell rules](dev/shell-rules.md) — the static rules Auto checks shell
  commands against.
- [Claude Code harness](dev/harnesses/claude-code.md) — observed Claude Code CLI
  behavior.
- [Pi harness](dev/harnesses/pi.md) — observed Pi RPC behavior.
- [Documentation maintenance](dev/documentation.md) — writing guides, formatting
  docs, and capturing screenshots.
