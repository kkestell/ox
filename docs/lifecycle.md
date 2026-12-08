# What keeps running when you leave

Closing the Ox window or quitting `Ox.app` does not stop your agents. Work
continues inside `oxd` on your Mac, and you can reconnect at any time from your
Mac or your iPhone.

## `Ox.app` and `oxd` are separate processes

`oxd` is the daemon bundled inside `Ox.app`. It owns workspaces, sessions,
SQLite history (`ox.db`), worktrees, and harness processes. `Ox.app` on Mac and
iPhone are clients that connect to `oxd`.

| Action                                       | Effect on running agents                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| Close the Mac window or quit `Ox.app`        | Agents keep running inside `oxd`; the Ox ring icon remains in the menu bar.             |
| Background or close Ox on iPhone             | Connection suspends; agents keep running on your Mac.                                   |
| **Stop** (**⌘.** or **Escape**) in a session | Interrupts that session's active turn without stopping sibling or child sessions.       |
| Menu bar **Ox → Quit** (once)                | Gracefully stops `oxd`, closes sessions, and waits for harness child processes to exit. |
| Menu bar **Ox → Quit** (twice)               | Force-kills remaining harness child processes and exits `oxd` immediately.              |

When you reopen `Ox.app` on Mac, it reconnects to the already-running `oxd`. If
no `oxd` is running, `Ox.app` launches its bundled `oxd` automatically through
your login shell.

## Auto-parking saves resources without losing context

A saved session does not need a live harness process forever.

1. When a session is idle with no waiting approvals (and for Claude Code, no
   running background tasks or pending schedules), `oxd` starts the park timer
   configured by `auto_park_minutes` in [`config.json`](configuration.md)
   (default **5 minutes**; set `0` to disable).
2. When the timer fires, `oxd` stops the harness process and marks the session
   **parked**. Its full transcript, settings, and worktree stay intact.
3. The next time you send a prompt—or a child report or parent message arrives—
   `oxd` relaunches the harness and resumes its saved native conversation
   automatically.

When `oxd` restarts (for example, after a reboot or upgrade), every persisted
session loads in the **parked** state and resumes on demand when next prompted.
In-memory undelivered parent/child reports are not preserved across an `oxd`
restart.

## Parking vs. archiving vs. deleting

- **Parked:** temporary process sleep. Conversation and worktree remain ready;
  sending a prompt wakes the session seamlessly.
- **Archived (**⌃⌘A**):** moves an idle, background, or parked session (and its
  children) out of active use; stop any running or approval-waiting turn first.
  The transcript stays readable under **Archived**, and its managed worktree
  folder is removed while keeping its Git branch. **Unarchive** brings it back
  and recreates the worktree from that branch when next prompted.
- **Deleted:** permanently removes the session's transcript and attached images
  from `ox.db` (refused while child sessions exist, or while a worktree holds
  uncommitted or unpushed work).

See [Files and storage](storage.md#session-cleanup) for exact cleanup rules.
