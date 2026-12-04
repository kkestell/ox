# Review: Pi as a third harness

## Scope and coverage

Reviewed the uncommitted working tree on branch `pi-harness`, untracked files
included (`internal/pi/`, `docs/harnesses/pi.md`), against base `b515ce1`
(`git merge-base origin/main HEAD`) and the plan
`agents/plans/2026-12-04-pi-harness.md`. The user approved every product
question in the plan as recommended.

Concern reviewers covered lifecycle (every RPC request and reply, events, exit,
startup timer, judgments, approvals, interrupt, configure chain, park and
resume), boundaries (Pi's RPC and `-p` output, extension UI requests, the
startup check, configuration, `OX_PI_MCP`, session files, instruction files),
and construction (state owners, tests, conventions, documents). Findings were
confirmed from the source, against real Pi 1.5.2, or both.

The requirements diff matches the plan's Requirement changes word for word,
reflowed.

Decisions the implementer made beyond the plan:

- **A refused or handled prompt with earlier prompts queued in Pi ends the
  session.** Accepted, see F14.
- **Auto reads Pi's instruction files the way Pi finds them.** Accepted. It
  matches Pi's "Context files" rules and mirrors Claude's `instructions`. Its
  missing harness record is F4.
- **`Start` does not re-run the model check.** Accepted. `get_state` at start
  refuses a model or level Pi did not select, and a stored session on a
  withheld model fails with Pi's own reason, as Retired settings and the plan
  expect.
- **The `-pi` flag.** The plan already names it (Design, implementation step
  7). Accepted.

Gaps:

- F2 is intermittent: 2 of 20 runs in the lifecycle reviewer's reproduction
  against real Pi.
- F14, F15, and F16 were traced from Pi's source and not reproduced. Each
  needs a particular user extension or a long session.

## Summary

| ID  | Severity | Category      | Action   | Status | Title                                                                |
| --- | -------- | ------------- | -------- | ------ | -------------------------------------------------------------------- |
| F1  | High     | Requirements  | Fix      | Open   | A Pi session whose worktree folder and branch are gone never starts  |
| F2  | Medium   | Settling      | Fix      | Open   | Stop hangs when Pi opens the next call's approval after abort        |
| F3  | Low      | Correctness   | Fix      | Open   | The deny field tells Pi and Ur users to "Tell Claude"                |
| F4  | Low      | Documentation | Fix      | Open   | Pi's context-file discovery is not recorded in `pi.md`               |
| F5  | Low      | Simplicity    | Fix      | Open   | `interrupting.abortSent` is never read                               |
| F6  | Low      | Construction  | Fix      | Open   | The session file path is kept in two fields                          |
| F7  | Low      | Testing       | Fix      | Open   | `TestLivePi`'s post-interrupt assertion cannot fail                  |
| F8  | Low      | Testing       | Fix      | Open   | `approval_test.go` sets the private `decider` after construction     |
| F9  | Low      | Documentation | Fix      | Open   | `architecture.md` restates Pi's approval requirement                 |
| F10 | Low      | Documentation | Fix      | Open   | `protocol.md` restates which inputs an interrupt drops               |
| F11 | Low      | Construction  | Rejected | —      | The startup timer outlives the starting phase                        |
| F12 | Low      | Construction  | Rejected | —      | Pi's read-only tools are listed in two packages                      |
| F13 | Low      | Construction  | Rejected | —      | Auto's routing is copied from the Claude agent                       |
| F14 | Medium   | Correctness   | Rejected | —      | A handled prompt behind a queued steer ends the session              |
| F15 | Low      | Settling      | Rejected | —      | Stop waits out a pre-prompt compaction                               |
| F16 | Low      | Correctness   | Rejected | —      | An extension's custom message makes the session resumable too early  |

## F1. A Pi session whose worktree folder and branch are gone never starts

High · Requirements · Fix · `internal/pi/harness.go:79`

Pi's `--session <file>` runs the session in the working directory recorded in
the file. It ignores the process's directory. When that directory no longer
exists, RPC mode exits with an error. The plan and `docs/harnesses/pi.md`
("Resume") assumed instead that `--session` resumes from any working
directory.

Working directory requires that a worktree session whose folder and branch are
both gone runs in the workspace directory, and that "the conversation
continues either way". `runDirectory` (`internal/server/session.go:351`) does
pick the workspace. Pi then exits at once with `Stored session working
directory does not exist: …`, and Ox shows a failed start. `OnResumable("")` is
never called, so every later prompt fails the same way and the session stays
unusable, across `oxd` restarts too. This also breaks "Pi sessions" ("parks
and resumes its conversation like a Claude session").

Steps: run a Pi session in its own worktree. Archive it (the folder is
removed), delete its branch, unarchive it, and send a prompt.

### Evidence

Live, Pi 1.5.2. A session file whose header `cwd` does not exist, run with
`pi --mode rpc --provider opencode-go --model claude-haiku-5-5 --thinking low --session <file>`
from another directory, exits 1 with
`Stored session working directory does not exist: … / Session file: … / Current working directory: …`.
After that directory is created, the same command answers `get_state`
normally. Pi's `docs/sessions.md` describes the same rule. Its entry-point table
says `--session` uses "the session's working directory", and "Other modes exit
with an error" when that directory is missing. It lists `--fork <path>` as the
way to carry a session into the current directory as a new session.

### Action

Fix at the cause, which is where Ox chooses Pi's resume flag. When the resume
token's recorded working directory is not the run directory, start Pi with
`--fork <file>` in the run directory instead of `--session <file>`. Read the
recorded directory from the session file's header line. Report the fork's new
session file as the token, the way a new conversation's file is reported, so
the next start resumes the fork.

Correct `docs/harnesses/pi.md` ("Resume"): `--session` runs in the recorded
directory and exits when it is missing, and `--fork` carries the conversation
into the current directory under a new file.

Test: a `harness_test.go` case with a stand-in `pi` that records its arguments.
A token whose header directory differs from the workspace starts with `--fork`.
One that matches starts with `--session`. Extend `TestLivePi`'s resume step:
make the session's recorded directory disappear before the send, and assert
the turn runs with no lost-conversation notice.

## F2. Stop hangs when Pi opens the next call's approval after abort

Medium · Settling · Fix · `internal/pi/approval.go:24`

Pi checks the next tool call's hook before it checks the abort signal, when an
assistant message makes several calls. Ox writes the dialog's cancel,
`clear_queue`, and `abort` as separate lines. When Pi reads the cancel before
the `abort` line, call 1's hook returns and call 2's `ox:tool_call` dialog
opens. Ox's `dialog` routes that dialog as usual, even though the agent is
`*interrupting`. In Manual, or in Auto for a command `autocheck` asks about, it
becomes a new approval.

Pi's `abort` waits for idle and so never answers while that dialog is open.
`aborted` never runs, the Stop request gets no reply, and the session shows a
new approval card for a call that will not run. A second Stop only joins
`stops`. The session does not park, and it recovers only once the user answers
the card. This breaks Stop and Approvals wait.

Steps: in Manual, the model writes one message with two `bash` calls. The first
approval appears, and the user presses Stop.

### Evidence

Traced in Pi's source by the lifecycle reviewer:

- pi-agent-core `executeToolCallsParallel` runs each call's hook in turn, and
  `prepareToolCall` calls the hook before it checks the signal.
- `ox.js:14` calls `ctx.ui.input` without a signal, so `createDialogPromise`
  (`rpc-mode.js:51`) never cancels the dialog on abort.
- `session.abort()` waits for idle.

Reproduced against real `pi --mode rpc` with `ox.js`. A local SSE provider
returned two `bash` calls in one message, and a driver wrote the cancel,
`clear_queue`, and `abort` back to back, as Ox does. In 2 of 20 runs a second
`ox:tool_call` dialog opened, and `agent_settled` and the abort response never
came. With a 50 ms pause after the cancel line it happened 2 of 2 times.
Intermittent.

### Action

Fix in the agent, which knows it is stopping. A tool-call dialog that arrives
while the phase is `*interrupting` is answered `cancelled` at once. It is not
asked, judged, or published. Pi then blocks the call and the abort completes.
That leaves `abortSent` with no reader (F5).

Passing `{ signal: ctx.signal }` to `ctx.ui.input` in `ox.js` also helps: Pi
then resolves open dialogs itself on abort, and opens none once aborted. It is
not enough alone, since the race above opens the dialog before the signal is
set.

Test: an `agent_test.go` case. Interrupt while an approval waits, then feed an
`ox:tool_call` `extension_ui_request` after `abort` is written. Assert that a
`cancelled` response is written for it, no approval is published, and `abort`'s
response ends the interrupt and calls `done`.

## F3. The deny field tells Pi and Ur users to "Tell Claude"

Low · Correctness · Fix · `apple/Sources/Ox/ApprovalsView.swift:103`

The deny reply field's placeholder is "Tell Claude what to do instead" for every
session. Ur sessions already showed it, and this change shows it on every Pi
approval too (the screenshot at `/tmp/piprobe/look/pi-approval.png`). The
change spreads the wrong name to a new harness, so it is fixed here.

### Evidence

`ApprovalsView.swift:103` holds the literal, and the Pi approval screenshot
shows it under a GPT-6.2 Sol session.

### Action

Name the session's agent. Claude sessions keep "Tell Claude what to do instead",
the wording Claude Code itself uses. Pi and Ur sessions read "Tell the agent
what to do instead". Choose the text from the session's harness in the view. No
test: a look at a Pi approval confirms it.

## F4. Pi's context-file discovery is not recorded in `pi.md`

Low · Documentation · Fix · `internal/pi/approval.go:210`

`instructions()` encodes which instruction files Pi loads, and in what order:

- the agent directory (`PI_CODING_AGENT_DIR` or `~/.pi/agent`), then each
  directory from `/` down to the session's;
- in each one, the first of `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md`.

That matches Pi's `docs/configuration.md` ("Context files"). The plan's
harness-assumptions rule puts every such assumption in `docs/harnesses/pi.md`,
and it is not there. Claude's equivalent is in `claude-code.md`.

### Evidence

`grep -n -i "AGENTS" docs/harnesses/pi.md` finds no context-file section.

### Action

Add the discovery rule to `docs/harnesses/pi.md`.

## F5. `interrupting.abortSent` is never read

Low · Simplicity · Fix · `internal/pi/agent.go:54`

`abortSent` is set in `abort` and read nowhere. Its comment implies a guard
that no code applies.

### Evidence

`grep -n abortSent internal/pi` shows only the declaration, its comment, and
the assignment at `agent.go:474`.

### Action

Delete the field and its comment. F2's fix keys on the `*interrupting` phase
and does not need it.

## F6. The session file path is kept in two fields

Low · Construction · Fix · `internal/pi/agent.go:95`

`resumable` and `sessionFile` hold the same path once the first `message_end`
reports it. The only distinct facts are the resumed token, which `started`
needs for its lost-conversation check, and a new conversation's file still
waiting to be reported.

### Evidence

`messageEnd` (`agent.go:414-416`) copies `sessionFile` into `resumable`, and
neither is read again except to test emptiness.

### Action

Keep one field for a path that has not yet been reported. `started` sets it
from `get_state` for a new conversation, and `messageEnd` reports and clears it.
Read the resumed token from the options where `started` needs it. The existing
`OnResumable` tests in `agent_test.go` carry it.

## F7. `TestLivePi`'s post-interrupt assertion cannot fail

Low · Testing · Fix · `internal/server/live_test.go:1684`

After the Stop case, the test asserts that the next `prompt` update names the
next send's ID, "the next prompt Pi takes is the next one sent". The agent
takes inputs by count. If Pi had kept the queued steer, the next run's first
user message would still be labeled with the next send's ID, so the assertion
cannot observe a kept steer. The `prompt_cancelled` assertion before it does
exercise the drop.

### Evidence

`take` (`agent.go:365`) takes the tracker's oldest written input on any user
`message_start`, whatever its text.

### Action

Make the step observe a kept steer: after the next turn, read Pi's session
file (the token) and assert that no user message holds the steer's text.
Otherwise drop the assertion and the comment's second clause.

## F8. `approval_test.go` sets the private `decider` after construction

Low · Testing · Fix · `internal/pi/approval_test.go:134`

The test assigns `f.a.decider` after `newAgent`, which already takes `decider`
as a parameter.

### Evidence

`newAgent(..., options, decider)` at `agent.go:113`, against the assignment at
`approval_test.go:134`.

### Action

Pass the stub decider through the fixture's constructor.

## F9. `architecture.md` restates Pi's approval requirement

Low · Documentation · Fix · `docs/architecture.md:485`

"The Pi agent" section restates which calls ask in Manual and Auto. The
requirement "Pi's tool approvals" owns that rule.

### Evidence

`docs/architecture.md:485-486` against the requirement's text.

### Action

Replace the restatement with a link to the requirement. Keep the architecture
facts: routing lives in `oxd`, and the extension only forwards.

## F10. `protocol.md` restates which inputs an interrupt drops

Low · Documentation · Fix · `docs/protocol.md:534`

"A Pi session's interrupt also drops the inputs Pi holds queued" repeats the
sentence before it: every input the harness has not taken is dropped.

### Evidence

`docs/protocol.md:529-535`.

### Action

Delete the sentence. Link Pi's interrupt beside Claude's at the top of the
section if the link is wanted.

## F11. The startup timer outlives the starting phase

Low · Construction · Rejected · `internal/pi/agent.go:135`

The plan's Construction named `starting{timer}`. The code keeps
`starting{timedOut}` and a timer that is never stopped. `Handle` ignores a
`startupTimeout` outside `*starting`, and the goroutine exits on `done`.

### Action

Rejected: no state the design forbids can result, and keeping it costs less
than changing it.

## F12. Pi's read-only tools are listed in two packages

Low · Construction · Rejected · `internal/autocheck/model.go:208`

`pi.readOnlyTools` and `autocheck.readOnlyTools` both name `read`, `grep`,
`find`, and `ls`.

### Action

Rejected: they decide two rules. One is which calls run without asking. The
other is which calls the decision model's recent actions leave out. The lists
coincide today, but neither is derived from the other.

## F13. Auto's routing is copied from the Claude agent

Low · Construction · Rejected · `internal/pi/approval.go:120`

`judge`, `judged`, `ask`, and `withdrawApprovals` repeat the Claude agent's.

### Action

Rejected: the plan chose this, each copy acts on its own agent's state, and the
copies have not drifted. Claude passes `Description` because Claude's `Bash`
has one, and Pi's `bash` schema has only `command` and `timeout`.

## F14. A handled prompt behind a queued steer ends the session

Medium · Correctness · Rejected · `internal/pi/agent.go:383`

This is the implementer's decision beyond the plan. A prompt that Pi refuses,
or that an extension command or input handler consumes, while earlier inputs
are still queued in Pi, ends the agent with "Pi broke its protocol".

### Action

Rejected: unconfirmed, and it needs the user's own extension command or input
handler, used while another message is already queued. In that case the
failure is clear, and the next send resumes the conversation. Ox's own inputs
cannot reach it.

## F15. Stop waits out a pre-prompt compaction

Low · Settling · Rejected · `internal/pi/agent.go:465`

Pi runs threshold compaction before it answers a `prompt` with `started`. An
interrupt waits for that answer before writing `abort`.

### Action

Rejected: unconfirmed, and only a delay. Stop still completes once Pi answers,
and Pi's `abort` cancels a running compaction.

## F16. An extension's custom message makes the session resumable too early

Low · Correctness · Rejected · `internal/pi/agent.go:410`

`messageEnd` reports the session file on a `custom` message. If the first input
of a new session is consumed by an extension command that posts one, Pi has not
written the file yet, and the next resume finds it empty.

### Action

Rejected: unconfirmed, and it needs the user's own extension command as the
session's first input. A user message or reply in the same session writes the
file.

## Checks run

- Read the Pi approval screenshot at `/tmp/piprobe/look/pi-approval.png`. It
  shows Pi's mark, the `Bash` approval card with its command, and the placeholder
  in F3.
- Live probes against Pi 1.5.2 for F1 and F2, run by the concern reviewers with
  temporary files they removed.
- Took `make test`, `make live` (TestLive, TestLiveUr, TestLivePi),
  `make mac-test`, `make ios`, and `make mac-bundle-test` as passed, from the
  implementing session's report.

## Verification 1

Checked the uncommitted working tree on `pi-harness` (base `b515ce1`) after the
fix session. The fix session reports `make test`, `make live` (TestLive,
TestLiveUr, TestLivePi), and `make mac-test` passing on the final tree. Its
look at a Pi approval (`/tmp/ox-pi-look/pi-approval.png`) was read here. This
session ran `make ios`, since the F3 view change also builds for iPhone: build
succeeded.

| ID  | Status   | Evidence |
| --- | -------- | -------- |
| F1  | Resolved | `resumeFlag` (`harness.go`) reads the session file's header and starts Pi with `--fork` when the recorded directory is missing or is not the run directory (`os.SameFile`), else `--session`. `started` sets `unreported` to the fork's new file, and the first `message_end` reports it. `TestResumeFlag`, `TestForkResumable`, and `TestLivePi`'s gone-directory step, which checks the fork holds the earlier conversation, cover it. `pi.md` ("Resume") is corrected. |
| F2  | Resolved | `dialog` answers every dialog `cancelled` while the phase is `*interrupting`, before routing. `ox.js` also passes `ctx.signal`. `TestInterruptCancelsLateToolCalls` covers it. |
| F3  | Resolved | `replyPrompt` keeps "Tell Claude what to do instead" for Claude sessions and shows "Tell the agent what to do instead" otherwise. The screenshot shows the new text on a Pi approval. |
| F4  | Resolved | `pi.md` has a "Context files" section that matches `instructions()`. |
| F5  | Resolved | `abortSent` and `abort`'s parameter are gone. |
| F6  | Resolved | `resumed` (the file Pi started on) and `unreported` (a file not yet reported) replace the two copies. |
| F7  | Resolved | After Stop, `TestLivePi` reads Pi's session file and checks that no user message holds the dropped steer's text. |
| F8  | Resolved | `newDecidingFixture` passes the decider to `newAgent`, and `approval_test.go:134` uses it. |
| F9  | Resolved | `architecture.md:485` links "Pi's tool approvals" instead of restating it. |
| F10 | Resolved | The duplicate sentence is deleted, and Pi's interrupt is linked beside Claude's. |

No new findings. Fixes reviewed for regressions:

- A forked start that parks before its first message leaves the old token in
  place, so the next start forks again from the same file. The conversation
  still continues.
- A dialog cancelled during an interrupt blocks a call in a turn that is being
  stopped anyway.

## Verdict

Ready to commit. F1 through F10 are resolved.
