# Ur roadmap

Ur is a native desktop app for working with coding agents. The window attaches to a per-user daemon, `urd`. `urd` runs the agents, so closing the window leaves work running. Restarting or upgrading `urd` stops them. Work they were doing continues in a new agent; other sessions resume on the next message. Ur replaces Ox when we can use it for everyday work on Ur itself.

## Where we are

| Milestone | Status |
| --- | --- |
| 1. Live upgrades | Done. Ship a signed macOS app and register the login agent. Keeping agents alive across replacement was later removed. |
| 1.5. Simplify storage | Done. Remove the byte service, archive and tail viewer. |
| 2. Use Pi to work on Ur | In progress. The signed upgrade is verified on macOS. The real-work check remains. |
| 3. Session lifecycle | Done. Idle sessions park, stopped sessions resume from Pi's saved context, and sessions archive and unarchive. `make test-pi` and `make test-pi-upgrade` prove the gate. |

## Milestone 2

Open two sessions in the same checkout. Trace a problem in one and review a proposed fix in the other. Switch between them, inspect a file read, interrupt, redirect, close the window and come back. Install a new build while an answer streams and continue without restating the task.

### Shipped on main

1. **Pi conversation.** Send, stream, inspect tools and thinking, interrupt and follow up with the same process. `make test-pi` exercises real Pi with a loopback provider.
2. **Concurrent sessions and history.** Sessions can share files without sharing context. SQLite stores ordered conversation items. A failed or stalled agent does not block another session.
3. **Conversation window.** Group sessions by folder, stream selectable Markdown and code, expand thinking and tool calls, and reconnect without replaying commands.
4. **Unknown tool outcomes** (`bb99da5a`). Distinguish a call known not to have run from one whose result was lost.
5. **One crate per harness** (`d9b4505b`). Verified pre-split → new daemon with an answer in progress and a running tool. Both kept their original holder and child PIDs, offsets, item order and follow-ups. This was not a signed installation test.
6. **Installed upgrade.** `make test-pi-upgrade` uses real Pi and the [loopback provider](harnesses/pi.md). A signed upgrade stops two Pi sessions, one mid-answer and one at rest. The first continues its work from Pi's saved context; the second keeps its context for a follow-up. See [signed checks and recovery](../AGENTS.md#checks).

The first-use fixes are on `main`. `5941fb43` starts a session from the folder picker, uses harness-neutral labels, restores tool-row padding and removes redundant tooltips and routine completion rows.

**Test reliability.** Fixed holder deadlines and traffic (`a4573e23`), explicit test lock release (`762b4bdc`) and daemon readiness (`ac778282`). Window tests now wait for usable controls and verify that Escape dismisses the confirmation without interrupting work. The installation audit found no changes needed.

### Milestone gate

Use installed Ur and the intended Pi model for a real change in a trusted checkout. Inspect a call, interrupt and redirect the agent, reopen the window and upgrade during work. Continue without restating the task. Inspect the diff, run the project's checks and record anything that still required Ox.

## Milestone 3

Keep many sessions without keeping many agents running. A session outlives its process: park it when idle, stop it and come back later, archive it when the work is done. The agent's context survives each of these.

### Scope

1. **Park.** Stop the agent of an idle session. The session stays listed and ready. The next message starts a new agent that resumes the saved context.
2. **Resume.** A stopped session accepts a new message and continues from the context the harness saved, not a replay of the displayed transcript. Pi drops `--no-session` and resumes its own session file; see [Pi session behavior](harnesses/pi.md).
3. **Archive.** Hide a session from the sidebar, keep its transcript readable and refuse new messages. Unarchive returns it as a stopped session that can resume.

### Decisions

- Parking is automatic after 10 idle minutes.
- A missing Pi file means Pi never saved a message, so Pi starts empty.
- A missing directory fails startup with Pi's diagnostic and leaves the session stopped.

### Milestone gate

Park a Pi session, then send a follow-up that depends on earlier context and get a correct answer without restating it. Repeat after Stop, after a daemon restart and after a signed upgrade. Archive the session, read its transcript, unarchive it and continue.

## Product decisions

- **Ownership.** `ur` owns the window and installation and learns the available harnesses from `urd`. `ur-protocol` owns the socket messages. `urd` owns session rules, work IDs, persistence and streaming. `ur-harness` defines shared items and changes. `ur-pi` and `ur-claude` own everything specific to their harness: how to launch it, its records, commands and changes; they never mutate a session. `ur-agents` is the only crate that depends on them; it lists the harnesses and dispatches to each, and `make lint` enforces that. `urd` runs each agent as its child. Harness crates have no daemon, database, socket or UI dependency.
- **Sessions.** A stable session ID identifies history, not a process or native harness ID. Send to a ready or stopped session. Send to a working session steers it: the steer waits in a queue the window shows and enters the conversation when the agent takes it. Interrupt targets a specific piece of work, drops steers not yet taken and leaves the conversation open. Stop ends the agent and drains its output. A stopped session resumes on the next message from the harness's own saved context. Each harness runs with its own configuration, login and conversations in Ur's data directory, free of the user's settings and environment overrides for it. Pi runs with `--session` on a file Ur names. Claude Code resumes the conversation ID Ur derives from the session ID once its first model request shows the prompt is saved. A session's model and effort, chosen from those its harness lists, apply to a running agent as soon as its harness takes them and to a stopped one when it starts.
- **History.** Save prompts, finished blocks, tool calls, results and outcomes, not raw RPC traffic or one transaction per token. Keep useful partial output on interruption. Never replay a command whose outcome is uncertain. Only report that a tool did not run when the agent rejected it or the work settled without a start.
- **Window.** Switch or reconnect using a fresh snapshot followed by live changes without a gap. Ignore stale selections, keep focus when other sessions update and follow output only from the bottom. Disable commands while offline. Enter sends, Shift-Enter inserts a newline, Escape dismisses an overlay before interrupting. The selected folder is a working directory, not a sandbox.
- **Upgrade and restart.** The installer swaps the bundle and restarts `urd`. On exit `urd` stops every agent and records nothing more, and launchd stops any agent a crashed `urd` leaves in its process group. The next `urd` marks unfinished work interrupted, without the text still streaming, and asks each agent that was working to continue it from the harness's saved context. Other sessions resume on the next message. Until Ur is ready for real use, a schema change has no migration and the old database is deleted.
- **Crash.** Keep committed history. No promise to preserve in-flight work across power loss, logout or reboot.

## Beyond Milestone 3

- Add [Antigravity](harnesses/antigravity.md) alongside [Pi](harnesses/pi.md) and [Claude Code](harnesses/claude-code.md). Choose the permission mode per session.
- Group sessions by workspace and recent activity. Support images, slash commands, skills and nested subagent activity.
- Answer approvals and questions in place of the composer. Notify the user when work finishes or needs attention.
- Ship Linux with a systemd user service alongside the macOS bundle and login agent.
