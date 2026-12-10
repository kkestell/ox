---
covers: >-
  Explanation of what keeps running when the web client closes: the processes
  that run sessions, pausing and parking, and what the menu bar's Quit stops.
does_not_belong:
  - >-
    Installing Ox, starting it with make run, and updating it, which
    docs/installation.md covers.
  - >-
    Steps for archiving, deleting, and organizing sessions, which docs/usage.md
    covers, and what each leaves on disk, which docs/storage.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers.
  - >-
    Fixing startup and connection errors, which docs/troubleshooting.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# What keeps running when you leave

**Closing the page does not stop your agents.** Sessions run on your Mac in
`oxd`; the page in your browser only shows them. Open Ox again, on the Mac or
[another device](installation.md#reach-ox-from-another-device), and every
session is where it was.

## The page and the work are separate

Two background programs run Ox, each started when you log in:

- **`oxd`** owns workspaces, sessions, their history, worktrees, and the harness
  processes that run the agents. It shows the Ox ring in the menu bar.
- **`ox`** serves the web client and relays between each open page and `oxd`.

| Action                                  | Effect on agents                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| Close the tab or the browser            | Keep running. Approvals and questions wait for an answer from any page.                       |
| Switch away from Ox on a phone          | Keep running. The page reconnects when you return.                                            |
| Stop a session's turn                   | Pauses just that session. Other sessions, including its children, keep running.               |
| Menu bar **Quit**                       | Stops `ox` and `oxd`. `oxd` stops each session's harness and waits for its processes to exit. |
| Menu bar **Quit** again, while it waits | Kills the remaining processes and exits at once.                                              |

**Show Ox** in the same menu opens the web client in your default browser.

After **Quit**, Ox stays stopped until you log in again or start it with `make
run`; see [Install Ox](installation.md). When `oxd` starts, every session is
parked. Follow-ups and an accepted **Stop and send** replacement waiting for
handoff stay on the Mac when you close the page. They live in daemon memory:
quitting or restarting Ox discards them. Neither parking nor Resume replays
them. Restarting Ox does not clear a pause or unarchive a session.

## Parking

A session that sits unused does not need a harness process. Once its harness has
been unused for [`auto_park_minutes`](configuration.md#fields), five by default,
`oxd` stops the process and the session is **parked**. Unused means no turn is
running and nothing is waiting for you;
[Parking and resuming](harness-support.md#parking-and-resuming) lists what else
keeps a Claude Code session from parking. A value of `0` turns parking off.

A parked session keeps its transcript, settings, and working copy. The next
prompt starts the harness again and resumes its conversation. A message from its
parent or a report from a child can do the same unless the session is paused or
archived.

## Shell commands

Each shell call starts a fresh Bash in the session's directory. Commands read
end-of-file instead of waiting for input unless the agent starts them with input
open so it can send text. Commands that finish within five seconds return their
result to the agent. Longer commands, and commands started explicitly in the
background, return a process ID. This means the command started, not that a
server is ready.

A shell command belongs to the session, not the harness. It can keep running
while the harness is parked. When a background command finishes, Ox sends the
session its exit status and the start and end of its combined output (up to 16
KiB). The completion can wake a parked harness. If you stop a later turn before
the agent takes that result, it waits for you to resume, even if the command had
already finished. A turn taking only a completion does not notify you on success
unless the agent requests it.

[Processes](interface.md#processes) keeps the latest 16 shell calls. A new call
replaces the oldest finished command; when all 16 are running, another cannot
start. Archiving or deleting a session stops its commands and its children's
commands. Quitting Ox stops them all. The inventory does not survive a daemon
restart; the transcript does.

## Paused, parked, archived, and deleted

- **Paused:** you stopped active work. Only you can
  [resume the session](usage.md#steer-or-stop-a-turn). It may park in the
  meantime; parking does not clear the pause.
- **Parked:** the harness process has stopped. The session stays under
  **Workspaces** unless archived.
- **Archived:** the session and its children move to **Archived**. Their
  transcripts stay readable, and they take no prompts until unarchived. A
  top-level worktree session's folder is removed and its branch kept.
- **Deleted:** the session and its children are gone from Ox, with their history
  and images. The harness's own conversation files stay on disk.

[Session cleanup](storage.md#session-cleanup) lists exactly what each leaves.
