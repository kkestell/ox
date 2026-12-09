# What keeps running when you leave

Closing the Ox browser page does not stop your agents. Work continues inside
`oxd` on your Mac, and you can reconnect from your Mac or your iPhone.

## The browser, relay, and daemon are separate processes

`oxd` owns workspaces, sessions, SQLite history (`ox.db`), worktrees, and
harness processes. The `ox` relay serves the browser client and connects it to
`oxd`. Closing the browser or stopping the relay leaves the daemon running.

| Action                                                                | Effect on running agents                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Close the browser page or stop `ox`                                   | Agents keep running inside `oxd`.                                                       |
| Background or close Ox on iPhone                                      | Connection suspends; agents keep running on your Mac.                                   |
| **Stop** (or **Escape** when the command menu is closed) in a session | Interrupts that session's active turn without stopping sibling or child sessions.       |
| Menu bar **Ox → Quit** (once)                                         | Gracefully stops `oxd`, closes sessions, and waits for harness child processes to exit. |
| Menu bar **Ox → Quit** (twice)                                        | Force-kills remaining harness child processes and exits `oxd` immediately.              |

When you reopen the page, it connects through `ox` to the already-running `oxd`.
If the daemon or relay is stopped, start it again as described in
[Install Ox](installation.md).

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
- **Archived:** moves an idle, background, or parked session (and its children)
  out of active use; stop any running or approval-waiting turn first. The
  transcript stays readable under **Archived**, and its managed worktree folder
  is removed while keeping its Git branch. **Unarchive** brings it back and
  recreates the worktree from that branch when next prompted.
- **Deleted:** permanently removes the session's and its descendants'
  transcripts and attached images from `ox.db`. Ox stops running agents and
  refuses to delete worktrees holding work that would be lost.

See [Files and storage](storage.md#session-cleanup) for exact cleanup rules.
