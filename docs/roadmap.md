# Ur roadmap

Ur is a native desktop app for working with coding agents. The window attaches to a per-user daemon, `urd`. Each agent runs under its own holder, so closing the window leaves work running and a planned upgrade can replace the daemon without restarting the agent. Ur replaces Ox when we can use it for everyday work on Ur itself.

## Where we are

| Milestone | Status |
| --- | --- |
| 1. Live upgrades | Done. Ship a signed macOS app, register the login agent and keep child processes alive across replacement. |
| 1.5. Simplify storage | Done. Keep the holder and its output spool. Remove the byte service, archive and tail viewer. |
| 2. Use Pi to work on Ur | In progress. The client and daemon are running on macOS. The installed upgrade and real-work checks remain. |

## Milestone 2

Open two sessions in the same checkout. Trace a problem in one and review a proposed fix in the other. Switch between them, inspect a file read, interrupt, redirect, close the window and come back. Install a new build while an answer streams and continue without restating the task.

### Shipped on main

1. **Pi conversation.** Send, stream, inspect tools and thinking, interrupt and follow up with the same process. `make test-pi` exercises real Pi with a loopback provider.
2. **Concurrent sessions and history.** Sessions can share files without sharing context. SQLite stores ordered conversation items. A failed or stalled agent does not block another session.
3. **Planned handoff.** Transfer live sessions to the next daemon at complete record boundaries. Preserve incomplete output in the holder and consume each handoff once.
4. **Holder recovery.** A silent control connection does not hide holder exit.
5. **Conversation window.** Group sessions by folder, stream selectable Markdown and code, expand thinking and tool calls, and reconnect without replaying commands.
6. **Unknown tool outcomes** (`bb99da5a`). Distinguish a call known not to have run from one whose result was lost.
7. **One crate per harness** (`d9b4505b`). Verified pre-split → new daemon with an answer in progress and a running tool. Both kept their original holder and child PIDs, offsets, item order and follow-ups. This was not a signed installation test.

The first-use fixes are on `main`. `5941fb43` starts a session from the folder picker, uses harness-neutral labels, restores tool-row padding and removes redundant tooltips and routine completion rows. `54e53e50` checks the database read-only before installing or replacing a bundle. Cross-protocol preparation remains part of task 8.

### Remaining work

- **Reliable tests.** Holder deadlines and traffic (`a4573e23`), explicit test lock release (`762b4bdc`) and daemon readiness (`ac778282`) are done. Check the client and installation tests for concrete false passes or false failures. Fix the assumption in the existing test or remove duplicate coverage. No production hooks, scheduling guesses, repeated runs or tests of internal sequencing. Preserve real restart and upgrade coverage. Finish with independent review of the reliability changes.

### 8. Installed upgrade

Keep the installer hello, `Prepare` and its replies stable across versions. A daemon must answer an installer speaking a different protocol only for `Prepare`. With no live sessions, accept it. With live sessions, accept a compatible handoff format or refuse before replacement and name the sessions to end. Test this without a signed install.

Add `make test-pi-upgrade` using the signed install fixture, private roots and settings, real Pi and the [loopback provider](harnesses/pi.md). Give the login agent the isolated Pi environment on both installs.

1. Verify the agent finds Pi and Node and uses the expected model. Have two sessions read different files and verify the contents reach the model.
2. Pause one answer after a visible fragment, quit the window and let the other finish. Install a new build. Verify new client and daemon builds and PIDs, unchanged holder and Pi PIDs, and both conversations.
3. Release the paused answer. Verify one complete answer and a follow-up with pre-upgrade context. Start a new session on the new build and end all three.
4. Verify live upgrades, launchd restart and the negative control independently. Run signed checks separately, only with permission and no user holders. Keep the recovery command and restore an ordinary installation afterward. See [checks](../AGENTS.md#checks).

### Milestone gate

Use installed Ur and the intended Pi model for a real change in a trusted checkout. Inspect a call, interrupt and redirect the agent, reopen the window and upgrade during work. Continue without restating the task. Inspect the diff, run the project's checks and record anything that still required Ox.

## Product decisions

- **Ownership.** `ur` owns the window and installation. `ur-protocol` owns the socket messages. `urd` owns session rules, work IDs, persistence and streaming. `ur-harness` defines shared items and changes. `ur-pi` interprets Pi records and returns commands and changes; it never mutates a session. `ur-hold` owns child I/O, retained output and exit records. Harness crates have no daemon, database, socket or UI dependency.
- **Sessions.** A stable session ID identifies history, not a process or native harness ID. Send only when ready. Interrupt targets a specific piece of work and leaves the conversation open. End stops the child and drains remaining output. Today, ended sessions are readable but cannot resume. Pi runs with `--no-session`; the displayed transcript is not its model context.
- **History.** Save prompts, finished blocks, tool calls, results and outcomes, not raw RPC traffic or one transaction per token. Keep useful partial output on interruption. Never replay a command whose outcome is uncertain. Only report that a tool did not run when the agent rejected it or the work settled without a start.
- **Window.** Switch or reconnect using a fresh snapshot followed by live changes without a gap. Ignore stale selections, keep focus when other sessions update and follow output only from the bottom. Disable commands while offline. Enter sends, Shift-Enter inserts a newline, Escape dismisses an overlay before interrupting. The selected folder is a working directory, not a sandbox.
- **Upgrade.** Block new commands, verify handoff readiness and pause between records, not until work ends. Save the open items, work, opaque adapter state and next unread offset together. Hold the installer connection through the swap. On abandonment discard the handoff and resume. The replacement takes the daemon lock, consumes the saved state once and continues from each offset, including output written during downtime. Check compatibility with the preceding build when a saved format changes.
- **Crash.** Keep committed history. Without a valid handoff, mark unfinished work interrupted and stop remaining agents through verified holders. Never infer that a lost holder means its child stopped. No promise to preserve in-flight work across power loss, logout or reboot.

## Beyond Milestone 2

- Park idle sessions and resume saved harness context on the next message. Keep archived transcripts readable.
- Add [Claude Code](harnesses/claude-code.md) and [Antigravity](harnesses/antigravity.md) alongside [Pi](harnesses/pi.md). Choose harness, model, effort and permission mode per session.
- Group sessions by workspace and recent activity. Support images, steering during work, slash commands, skills and nested subagent activity.
- Answer approvals and questions in place of the composer. Notify the user when work finishes or needs attention.
- Ship Linux with a systemd user service alongside the macOS bundle and login agent.
