# Ox

Ox runs coding agents on your Mac. Open it in a browser on your desktop or phone
to work with the same sessions; the agents keep running when you close the page.

Use Claude Code, Pi, or the Antigravity CLI. Ask an agent to split a task across
child sessions, have another model review the result, or move independent
changes into their own Git worktrees.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-desktop-dark.png">
    <img src="docs/images/hero-desktop-light.png" alt="Ox on the desktop: workspaces with nested child sessions in the sidebar, a transcript where child sessions report back, a TypeScript file above a rendered Markdown file, and the session's files with their Git status">
  </picture>
</p>
<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-phone-dark.png">
    <img src="docs/images/hero-phone-light.png" alt="Ox on a phone: the session list, with a parent session's children expanded" width="402">
  </picture>
</p>

## Start here

1. [Install Ox](docs/installation.md) on your Mac.
2. Follow [Your first session](docs/getting-started.md) to explore a project
   without changing files.

## How-to guides

- [Manage sessions](docs/usage.md) — add workspaces; start, steer, and
  organize sessions; pick models and effort; attach images; run skills.
- [Permissions](docs/permissions.md) — choose Manual, Auto, or YOLO, and answer
  approvals and questions.
- [Work with a team](docs/teamwork.md) — delegate to child sessions and isolate
  edits in their own checkouts.
- [Inspect files and changes](docs/files.md) — browse a session's files and
  their Git status.
- [Use Ox from your phone or another computer](docs/installation.md#reach-ox-from-another-device)
  — serve Ox on your Tailscale network.
- [Troubleshoot Ox](docs/troubleshooting.md) — read the logs and fix startup,
  harness, and connection errors.

## Reference

- [Configuration](docs/configuration.md) — `config.json`'s fields, defaults,
  and startup checks.
- [Harness differences](docs/harness-support.md) — what each harness needs and
  supports.
- [Ox tools](docs/tools.md) — the MCP tools Ox gives agents, with example
  prompts for using them.
- [Interface reference](docs/interface.md) — shortcuts, sidebar marks, the
  session strip, and notifications.
- [Files and storage](docs/storage.md) — XDG paths, Keychain items, and what
  archiving or deleting a session leaves behind.

## Explanation

- [Sessions and working copies](docs/introduction.md) — workspaces, sessions,
  context, and checkouts.
- [What keeps running](docs/lifecycle.md) — closing the page, parking, and
  Quit.

## Contributing

Building or changing Ox? Start with [Contributing](CONTRIBUTING.md). Report
bugs and request features in
[GitHub Issues](https://github.com/kkestell/ox/issues).

Ox is available under the [0BSD license](LICENSE).
