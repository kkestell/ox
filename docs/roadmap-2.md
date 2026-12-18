# Roadmap

## Milestone 2: use Pi to work on Ur

[Milestone 1](roadmap.md) keeps a process running while Ur replaces itself.
[Milestone 1.5](roadmap-1.5.md) removes the counter archive and replay service.
Now make that process a coding agent we can actually work with.

Open two sessions in the Ur checkout. Ask one to trace a problem and the
other to review a proposed fix. Switch between them, inspect a file read,
interrupt one and change direction. Quit the window and come back to see what
happened. Install a new build while Pi works. Continue the conversation with
the same Pi process without restating the task.

The milestone is done when we can use installed Ur for a change in Milestone 3.
Keep Ox available alongside it.

### What has to survive

| Event | Promise |
| --- | --- |
| Close the window or lose the client connection | The daemon and agents keep working. Reopening shows the current conversation. |
| Install a new Ur build while Pi is answering or using a tool | The same holder and agent continue. Ur picks up the answer and accepts a follow-up. A brief outage in the window is fine. |
| Agent exits | Keep the conversation and show why it ended. Don't start a replacement. |
| Unexpected daemon or holder death | Keep the database consistent and committed history readable. Recover live work only if we know how. Otherwise report the loss. |
| Power failure, logout or reboot | No promise of live sessions, the last few bytes or the outcome of an in-flight command. |

An **upgrade is planned**. We can tell the old daemon before replacing it.
We don't have to install during agent startup, while sending a command or
while an interrupt is pending. We do have to install during a long answer or
tool call. Waiting for the whole conversation to go idle defeats the point.

A **crash is different**. Losing an unfinished answer or a message in flight
is acceptable. Guessing that a command didn't run and sending it again isn't.
The agent keeps working while no daemon reads it, so a tool call Ur last saw
requested or running has an unknown outcome. We don't promise exactly-once
execution or rollback of edits. Don't signal a process by a PID found on disk.

### Scope

- Start Pi in a local directory. Group sessions by directory. Several can
  share a checkout; they share files, not conversations. Ur doesn't arbitrate
  conflicting edits.
- Send text, read streaming Markdown, inspect thinking and tools, interrupt,
  follow up and end a session. Keep ended conversations readable.
- Use Pi's credentials and configured model. Show the actual selection.
  **Trusted directories only.** Before launch explain that Pi can run commands
  and change files as the user, without asking. The directory isn't a sandbox.

No second harness, model picker, approvals, steering, queues, draft storage,
attachments, slash commands, extensions, MCP, worktrees, notifications,
parking or resuming dead agents. No Linux installation yet. The daemon,
protocol, holder and harness crates still build for Linux.

### Decisions

**Owners.** Six crates. Each harness is one crate.

| Owner | Responsibility |
| --- | --- |
| `ur` | The window, selection, composer, rendering and reconnecting. |
| `ur-protocol` | Ur's commands, session summaries and conversation items. |
| Session in `urd` | Order user commands and agent output, own the conversation, decide which actions are available, apply the adapter's changes and save history. |
| `ur-harness` | What crosses between a session and an adapter: bytes to write, changes to items, readiness and outcome. |
| `ur-pi` | The Pi adapter: start options, native commands, parsing and what the records mean. |
| `ur-hold` | Keep one child alive, forward input and retain output. No knowledge of Pi, JSON or conversations. |

`urd` depends on `ur-harness` and `ur-pi`. `ur-pi` depends on `ur-harness`.
Neither harness crate depends on `urd`, SQLite, the socket or the window, and
Cargo enforces that. Conversation items have one definition, shared by the
wire, the store and the adapter. `urd` calls `ur-pi` directly. A trait over
harnesses, a registry and dynamic loading wait for a second harness.

One loop owns each live session. A slow child or client must not hold up a
second session. SQLite belongs to `urd`.

**The harness boundary.** Start with the observed behavior of
[Pi](harnesses/pi.md), [Claude Code](harnesses/claude-code.md) and
[Antigravity](harnesses/antigravity.md). It explains why the shared operations
are Send, Interrupt and End, not RPC requests with matching replies.

| Observation | Consequence for Ur |
| --- | --- |
| Pi can settle before replying to `abort`. Claude Code can answer the interrupt before work ends. `agy` doesn't reply to cancel. | The adapter says when another prompt is safe. A control reply alone doesn't decide it. |
| Claude can start work without a prompt. `agy` need not echo a prompt. | One user item per Send. Work and a user message are different things. |
| Claude can put a tool result in a user message. ACP can report a call outside any message. | Give a tool call its own item. Update it with its result. |
| Pi can repeat an answer. ACP may supply only chunks. | The adapter builds one answer from the evidence available. |

The session tells the adapter to send text or interrupt and feeds it output
and exit. The adapter returns bytes to write, changes to items and changes in
readiness or outcome. It never holds the session. The session applies each
change and derives from it what to save and what to stream. The adapter owns
native IDs, outstanding replies and the launch arguments. Its live state is
one value the session saves and restores at handoff without reading it. Test
this boundary with ordinary conversation examples. Don't implement pretend
Claude or ACP protocols, a capability registry or a common model of native
messages.

**Sessions.** Ur assigns a stable session ID, records the canonical directory
and associates the session with one holder for its lifetime. Neither the
holder's ID nor a native conversation ID identifies the user's history.

| State | Actions |
| --- | --- |
| Starting | End |
| Ready | Send, End |
| Working | Interrupt if supported, End |
| Interrupting | End |
| Ending | None |
| Ended | Read history |

Send is allowed only from Ready. Enter Working immediately. One user message
at a time, however many native requests or tool calls it takes. The session
assigns a work ID even if work began without a prompt. Interrupt targets that
ID so a late click can't stop the next answer. The adapter declares whether
it supports interruption. Ur enforces the same rules in the window and daemon.

Interrupt leaves the conversation open. Keep a completed answer even if Pi
was interrupted doing subsequent work. End asks the holder to stop the child
and drains through exit. A failed start, an unexpected exit and a lost holder
are distinct from a user choosing End. A lost holder doesn't prove the child
stopped.

**Starting Pi.** Use the [Pi launch and wire reference](harnesses/pi.md).
The client supplies a directory, never a program. Set the child's working
directory at spawn. Resolve Pi and Node using the launch agent's absolute
`PATH` entries followed by `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`
and `~/.cargo/bin`. Don't source shell startup files or search the project.
Missing Pi must not prevent opening history.

Keep the [holder start and publication sequence](../crates/ur-hold/src/lib.rs).
The holder starts the child in the working directory and separates stderr
from stdout. It drains stderr and keeps a short tail for diagnostics. Only
stdout contributes to the protocol stream and offsets. That is holder format
3. Reject older formats without deleting them.

Keep one writer per session. The holder reads one connection to `in` at a
time. Send complete commands in order. Dropping the connection lets the next
daemon write without giving Pi EOF. Use Stop on `ctl` for End. A successful
write isn't evidence that the agent acted on it. A permanent write failure
ends the session. Don't retry the command. If the holder can't forward input,
stop the child and report why rather than just dropping the input socket.

**History.** SQLite holds sessions and their ordered conversation items. Pi
holds its own model context. Never reconstruct one by prompting it with the
other. A user message, text block, thinking block, tool call with result and
work outcome are the things Ur stores, not copies of Pi's wire traffic.

Keep the current answer in memory. Show changes as they arrive. Save the user
message on Send and save completed blocks, calls and results as they finish.
On an ordinary interruption or exit save useful partial output with its actual
outcome. A rejected prompt gets an explanation, not an invented answer.

A tool that never ran is different from one whose outcome is unknown. Ur says
a tool never ran only when the agent's output shows it: the agent rejected
the call, or Ur read the output through the end of the work and the call
never started. A call still requested or running when Ur stopped reading, in
a crash or with a lost holder, is unknown.

There is no write to SQLite per token. Retire closed segments through the last
complete record, not through the last byte read. Keep the latest segment until
cleanup. A daemon crash can lose in-memory content. That is the trade for not
making every display update a transaction.

**Planned upgrade.** Borrow the [separation between a surviving process and
its replaceable owner](prior-art/index.md) from Orca. Milestone 1 already has
the process and the output spool. The new part is handing over the owner's
small amount of live state **once, at install time**.

1. Build and sign as today. Just before replacing the bundle, the installer
   asks the running daemon to prepare. First install needs no handoff. Refuse
   before the swap if a session is starting, ending, interrupting or writing
   input, or its adapter isn't ready for handoff. Say to try again. For Pi,
   wait until the prompt reply has arrived, not until the answer is done.
   A streaming answer or running tool is not a reason to refuse.
2. Stop taking new commands and pause each session between complete output
   records. Check readiness with commands blocked so a start or write can't
   slip through. Don't pause the children. The holders keep collecting stdout.
   Save the open items, current work, adapter state needed to finish it and
   next unread stdout offset together in SQLite. A partial record stays in the
   holder. Reply to the installer only after the save succeeds.
3. Keep the installer's connection open through replacement. If preparation
   fails or the installer goes away while the old daemon is still serving,
   discard the handoff before resuming. Otherwise use the existing bundle swap,
   registration and client relaunch.
4. The new daemon takes the existing daemon lock and reads the handoff before
   starting any drains. Restore the saved sessions and follow each matching
   holder from its saved record boundary, even if the child exited during the
   gap. Consume the handoff once. Never prompt Pi again to recover an answer.
   Output produced during the gap is just more input to the same adapter.

Without a valid handoff, don't pretend to know the state of an interrupted
conversation. Mark it interrupted, retain saved items and stop any remaining
agent through its verified holder. The counter checks from Milestone 1.5
prove that the process machinery works, not that Ur can reconstruct a Pi
conversation after an arbitrary kill.

Before the first Milestone 2 install or signed test, get permission to stop
the test counters, run `make uninstall` on the old build and move its roots
aside. Start with fresh roots. Don't migrate or delete an old counter database.

Preserve real conversation history. The handoff carries a format number. A
change to anything the handoff serializes changes that number. If a new build
can't read the live holder or handoff format, refuse before the swap and
explain which sessions must end first. When a format changes, check the
previous build's data, not just a reinstall of the same source.

The socket protocol version doesn't decide whether an install can proceed.
The installer's hello, Prepare and its replies keep their wire form across
protocol versions, and a daemon answers Prepare from an installer of any
version. With no live session the install proceeds. With live sessions only
the handoff format decides.

**Client.** Keep the local socket, handshake, request IDs, errors and 1 MiB
JSON line limit. Protocol 3 carries the session requests. Keep `list_clients`
and the holder operations for the installation and counter checks. The window
uses these operations:

| Request | Result |
| --- | --- |
| Watch sessions | Current summaries, then changes. Include directory, title, model, state, current work and available actions. |
| Open conversation | The selected session's ordered items, then live changes to those items on the same stream. |
| Start in directory | New session ID or an error. |
| Send text, interrupt work, end session | Acceptance or a reason for refusal. Acceptance isn't completion. |

Open the stream without a gap between its initial contents and later changes.
Send additions to growing text and update calls by item ID. On selection or
reconnection read the conversation afresh. Ignore replies for an old selection.
Keep summaries short and split large bodies to fit the line limit after JSON
encoding. A slow reader can disconnect and start over.

No replay cache, revision cursor or synchronization protocol beyond that.
Measure opening and reconnecting to a long coding session before deciding
whether to optimize either operation.

**Window.** Keep the GPUI Kit application, registration notice and reconnecting
transport. Build every control from the Kit's component for it. Write a custom
element only where the Kit has none. Put sessions grouped by directory on the
left and the selected conversation on the right. Use the first prompt as a
short title. Don't steal selection or focus when another agent answers.

- **New session…** or Command-N opens the directory chooser. Show the trust
  warning before starting. Show the actual provider, model and reported
  thinking level before enabling Send.
- Render selectable Markdown and code. Give each thinking block and tool call
  its own collapsed row. Show the tool, useful argument and outcome. Expand
  to see arguments and result. Follow new output only from the bottom.
- Enter sends, Shift-Enter inserts a newline. While working, offer Interrupt
  instead of Send. Escape dismisses an overlay first, otherwise interrupts
  when available. Confirm End by name and explain that it is final.
- The window is driven with the pointer and those shortcuts. The Kit's own
  keyboard handling stays as supplied. Ur adds no keyboard navigation.
- Show disconnection and disable commands while offline. Never automatically
  resend. If a reply was lost, say the outcome is unknown and let the user
  check the conversation. Unsent text need not survive closing the window or
  installing a new build.

### Tasks

Run in order, one at a time, under the
[project workflow](../AGENTS.md#workflow). Each task is one `/ox-task` unless
it names another starting stage. Apply the
[project checks](../AGENTS.md#checks). Test each gate's behavior directly.
Ordinary tests use private roots, controlled event order and no installed
harness, credentials, external provider or GUI. Use `scripts/test-named.sh`
for targets that select ignored tests by name. The commit that finishes a
task updates this table.

| Task | State |
| --- | --- |
| 1. A conversation with Pi | On `main`. |
| 2. Concurrent sessions and history | On `main`. |
| 3. Planned handoff | On `main`. |
| 4. Load gate | On `main`. |
| 5. Conversation window | Built on branch `ox/49kz9JjJZCX` at `840ca6b`. Not reviewed. |
| 6. Unknown tool outcomes | Not started. |
| 7. Harness crates | Not started. |
| 8. Installed upgrade | Not started. |

#### 1. A conversation with Pi

Implement the conversation items, session rules and Pi adapter in `urd`.
Drive them with a small recording of real Pi traffic and hand-built cases for
unusual orderings. Add `make test-pi` for the isolated loopback check in the
[Pi reference](harnesses/pi.md). Record the version tested.

Gate:

- `make test-pi` shows a real file read, streamed answer, interrupt and
  follow-up. The provider sees the file contents and earlier context
- replay the recording without Pi. One prompt yields one user item, each call
  gets its own result and the final answer doesn't repeat streamed text
- distinguish reversed parallel results, reused call IDs in successive turns,
  a call that never ran and an execution error. Handle a split record, split
  surrogate escapes, a retry and an interrupted compaction
- the shared session rules handle no prompt echo, no final text copy, work
  without a submission and cancellation without a reply. A stale interrupt
  never stops new work. No shared code matches on Pi events

#### 2. Concurrent sessions and history

Add SQLite to `urd` and build the conversation store at `Paths::database()`
(`ur.db`). Give it a schema version distinct from the counter database. Open
it under the daemon lock. Connect the holder, adapter and session and add the
session commands to the socket. Update the wire examples and mismatch tests.
Use a scripted child speaking recorded Pi RPC for daemon tests.

Give each holder one reader. On start and adoption, including a start that
publishes late, route agent output to the session, never to the counter drain.
Only the counter drain discards bytes from `first_retained()`. Keep counters
out of history. Allow a conversation database in the replacement and signed
install tests. Keep the signed fixture's check for fresh roots before install.

Gate:

- two sessions in one checkout and one in another can work independently.
  Check working directories, including a path with spaces. Stderr between two
  halves of a stdout record doesn't change the record or its offsets. Keep
  the holder's output grace test working with stdout alone
- race two Sends. Only one starts. Interrupt and follow up on the same PID.
  End a session during work and verify the saved history after reopening
- a missing program, startup failure, blocked or broken stdin, bad output or
  unexpected exit doesn't prevent another session from working. Have a child
  close stdin and stay alive, then send enough to break the pipe. Verify the
  holder stops it and Ur reports the input failure without retrying
- in a separate test, refuse an incompatible `ur.db` without changing it
- kill the daemon without preparing an upgrade. The database opens, completed
  history is readable and no prompt is automatically sent again. Don't assert
  how much unfinished text survives

#### 3. Planned handoff

Add preparation to the installer and daemon. Exercise it against a real holder
and scripted child before involving signing or launchd.

Gate:

- try to prepare during startup and during a pending command. The installer
  stops before replacement and the old session remains usable. Abandon a
  prepared install and check that work and input resume
- hand over during an answer and during a tool call. Leave an incomplete
  record spanning two segments. Let the child finish it and emit more output
  while the daemon is down. The new daemon completes the original items,
  without losing or duplicating text, a call or a prompt. The same child
  accepts a follow-up
- the replacement daemon's holder watch still reports the offline ticker exit
  and the survivor's new `exit 7` after rotation. `make test-skip-adoption`
  still distinguishes the builds by whether they list an independent ticker

#### 4. Load gate

`make test-load` fails in three ways:

- Run at `3851980` from Ox's `shell` tool, which gives a command its own
  process group in `oxd`'s session, the run dies 11 to 15 seconds into round 1.
  Every process in the group gets `SIGHUP` and `SIGCONT`, the pair the kernel
  sends a group it finds orphaned with a stopped member.
  `ending_a_hung_command_ends_its_descendants` in
  `crates/ur/tests/upgrade/install.rs` stops processes in that group. Eleven
  copies of that test running at once, with nothing else, don't cause the
  hangup. Test holders outlive a run that dies this way.
- Run at `3851980` in a session of its own, 82 of 800 suites failed, each in
  `install::tests::swap_requires_acceptance_and_keeps_the_connection_open` in
  `crates/ur/src/install.rs` with
  `Resource temporarily unavailable (os error 35)`.
- Run at `b8ae1d8`, 2 of 800 suites failed. `killed_holder_is_reported_lost`
  in `crates/urd/tests/holders.rs` timed out reading a reply in
  `crates/urd/tests/common/mod.rs`. The failure doesn't say which reply. The
  800 suites at `3851980` didn't repeat it.

The causes are unknown, so this task starts at Fix. Find the cause of the
hangup and of the install failure and fix each where it lies. Make the holder
failure name what the test was waiting for, find which process stalled and
why, and fix that. If the load runs with that evidence in place don't
reproduce the stall, report what they showed and stop.

Gate:

- the hangup and the install failure each have a named cause, with the
  evidence for it, and the fix is there
- the stall has a named cause, with the evidence for it, in the test,
  `urd` or `ur-hold`, and the fix is there. A killed holder still has a test
  that sees it reported Lost with its directory removed
- `make test-load`, run from Ox's `shell` tool, passes all 20 rounds
- `make test-skip-adoption` passes

#### 5. Conversation window

Build the session watch and the selected conversation's item stream in `urd`,
`ur-protocol` and `ur`. Don't send holder bytes to the window. Replace the
monitor and its one-watch test. Use the scripted child and private roots in
`make test-client-window`.

The implementation exists and has had no review, so this task starts at
Review. Stage the branch on `main` with `git merge --squash ox/49kz9JjJZCX`.
Run `/ox-review` on the staged changes against this gate and the Client and
Window decisions. Then check the facts and commit as `/ox-task` does.

Gate:

- create, switch, send, inspect, interrupt and end with the pointer. Check
  each shortcut. Cancel before launch. Check the trust notice, model, focus,
  scrolling, background output and ended history
- disconnect the client mid-answer without killing `urd`. Reconnect and switch
  sessions while output arrives. A fresh window and the reconnected window
  show the same conversation. No command repeats. A long title and a tool
  result over 1 MiB don't break it
- inspect the native window on macOS in both appearances. Save screenshots.
  Record transcript size, bytes transferred and time to display a long
  conversation on open and reconnect. No timing threshold in the test

#### 6. Unknown tool outcomes

Recovery from an unprepared crash and from a lost holder closes a requested
tool call as never run. Close it as unknown, as History requires. Keep never
run for a call the agent rejected and for a call still requested when Ur read
the output through the end of the work.

Gate:

- save a requested call, kill the daemon without preparing, and reopen. The
  call reads unknown. Earlier items are intact, the work has one interrupted
  outcome and no prompt is sent again
- a holder lost with a call requested closes that call as unknown
- a call Pi rejects, and a call still requested when work settles, read as
  never run
- the window names an unknown outcome without saying the tool ran or didn't

#### 7. Harness crates

Create `ur-harness` and `ur-pi` and move the Pi adapter out of `urd`, to the
boundary in Decisions. Behavior doesn't change. The adapter returns changes
and the session applies them. The program's name, its launch arguments,
record framing, native IDs, surrogate handling, deferred abort and handoff
readiness move to `ur-pi`. Work IDs, command legality, item mutation, what to
save, what to stream and handoff orchestration stay with the session in
`urd`.

Gate:

- Cargo's dependency graph matches Decisions. `make lint` checks both new
  crates for Linux
- no adapter function takes the session or writes its state, its items, its
  list of items to save or its stream changes
- the session rules are tested with hand-built changes: no Pi records, SQLite
  or socket
- the conversation, daemon and window tests pass with their assertions
  unchanged. `make test-pi` passes
- with the build before this task, prepare a handoff during a streaming
  answer and during a running tool, in private roots. The new build restores
  both: same holder and child PIDs, same offset, same item order, one
  consumption and a follow-up. If the saved shape changed, the format number
  changed with it, and the new installer refuses before the swap and names
  the sessions to end

#### 8. Installed upgrade

Add `make test-pi-upgrade` using the signed install fixture, private settings,
real Pi and the loopback provider. Give the test launch agent the isolated Pi
environment from the [Pi reference](harnesses/pi.md) on both installs. Run
this check, `make test-upgrade` and `make test-skip-setsid` separately, only
with permission, on the Mac with the signing identity and no user holders.
They replace the real app and login agent. Keep the recovery command and
restore an ordinary install afterward, without the test environment.

Make `urd` answer Prepare from an installer whose protocol version differs
from its own, as Planned upgrade requires. It refuses that connection's
other requests.

Gate:

- in an ordinary test, an installer speaking another protocol version
  prepares a daemon with no sessions and is accepted. With a live session it
  hands over when the handoff format matches, and is refused, naming the
  session, when it doesn't
- the launch agent finds Pi and Node. Verify the test model before prompting.
  Two sessions read different files. Check the contents in the model requests
- pause one answer after a visible fragment. Quit the window and let the other
  finish. Run `make install`. Check new client and daemon builds and PIDs,
  unchanged holder and Pi PIDs, the unfinished answer and the completed one
- release the response. Check one complete answer and a follow-up containing
  pre-upgrade context. Start a new session on the new build and end all three.
- the counter upgrade and its `setsid` negative control still pass, as does
  the separate launchd restart check in `make test-upgrade`

### Milestone gate

Use installed Ur and the intended Pi model for a real change in a trusted
checkout. Inspect a call, interrupt and redirect the agent, reopen the window
and upgrade during work. Continue without restating the task. Inspect the diff
and run the project's checks. Record the task and anything that still needed Ox.
