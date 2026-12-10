# Ox

Run Claude Code, Pi, and Ur, Ox's own harness for OpenRouter models, side by
side in your browser and on your phone. Ask an agent to split a task across
child sessions, have a different model review the result, and give parallel
edits their own Git worktrees.

Sessions run on your Mac inside `oxd`, with your installed coding tools and
their existing sign-ins. They keep working after you close the page, and the
desktop and the phone drive the same sessions.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-desktop-dark.png">
    <img src="docs/images/hero-desktop-light.png" alt="Ox on the desktop: workspaces with nested child sessions in the sidebar, a transcript where child sessions report back, and the session's files with their Git status" width="73%">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-phone-dark.png">
    <img src="docs/images/hero-phone-light.png" alt="Ox on a phone: the session list, with a parent session's children expanded" width="26%">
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
  edits in worktrees.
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
- [Interface reference](docs/interface.md) — shortcuts, sidebar marks, the
  status line, and notifications.
- [Files and storage](docs/storage.md) — XDG paths, Keychain items, and what
  archiving or deleting a session leaves behind.

## Explanation

- [Sessions and working copies](docs/introduction.md) — workspaces, sessions,
  context, and worktrees.
- [What keeps running](docs/lifecycle.md) — closing the page, parking, and
  Quit.

## Contributing

Building or changing Ox? Start with [Contributing](CONTRIBUTING.md). Report
bugs and request features in
[GitHub Issues](https://github.com/kkestell/ox/issues).

Ox is available under the [0BSD license](LICENSE).
