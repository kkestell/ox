# TODO

## Harness capabilities

- [ ] Have each harness declare its capabilities through `harness/list` so the
  SwiftUI apps only offer supported actions. Today the global command list
  offers `/compact` on `agy`, which refuses it; Ox only emulates `/clear` by
  starting a new ACP session.

  Open design questions: what the declaration covers, whether to pass through
  commands advertised by ACP agents, and compatibility with older clients.

## Native file viewer and composer

- [ ] Render Markdown files with heading anchors, a source toggle, YAML front
  matter, and checkout-relative images.
- [ ] Add zoom for raster images.
- [ ] Make the model picker searchable.
- [ ] Add the `agy` icon.
- [ ] Hide the effort control when a model has no effort levels.
- [ ] Show context tokens used versus capacity, warn when nearly full, and show
  quota pace in text rather than color alone.
- [ ] Show the resolved directory when approving a child session outside the
  parent's directory.
- [ ] Show meaningful input details on generic approval cards.
- [ ] Persist unsent text and image attachments for existing sessions across app
  restarts, as new-session drafts already do.

## Build, test, and release

- [ ] Add Makefile targets for iOS builds and device installation. The Mac
  already builds and installs through `make install`.
- [ ] Keep the packaged OxKit JSONL fixtures in sync with
  `internal/server/testdata/fixtures` when `make update-fixtures` runs.
- [ ] Replace the UI test setup's dependency on the removed `ur` harness and
  old iPhone pairing configuration. Run against current `oxd` with the fake
  harness; use a TLS endpoint only for pairing tests.
- [ ] Run OxKit and XCUITest in macOS CI.
- [ ] Provide a way to drive taps and inspect accessibility in the iOS simulator.
- [ ] Decide how to sign and distribute the apps beyond local Mac installs and
  iPhone sideloading.

## Native policy and docs

- [ ] Define the native UI testing, simulator, and screenshot workflow in
  `AGENTS.md`, along with any design-token and SF Symbols conventions.
- [ ] Decide where to document native installation, iPhone pairing, and
  contributor workflows now that the former guides are gone.

## GitHub Archive

The full text of all open GitHub issues, copied here so the issues can be deleted from GitHub.

### #327 — Give Auto's decision model the context it needs to catch interference and discarded work

https://github.com/kkestell/ox/issues/327 · label: enhancement

Auto judges shell commands with static shell rules plus a decision model (a small model that answers fixed yes/no questions with a probability), since #313. Against Claude Code's auto mode classifier on about 24,000 past auto-mode commands, that pipeline catches 32 of 52 blocked commands while asking about 20 of every 1,000.

Most of the 20 blocks it misses, and most of its needless asks, come from what the model cannot see. These ideas would each be measured with the `cmd/autoeval` harness, which scores the pipeline against labeled Claude Code history, before landing.

#### Ideas

- **What the session itself started.** Half the misses kill or disturb something another session started: `pkill -f dev.mjs`, `make dev` while another stack holds its ports, `rm -rf /tmp/<prefix>-*` over a shared temporary directory. The model sees only the last five actions, so it assumes the agent started them. Ox's session sees every tool call, so it could pass the processes the session started in the background and the files and directories it created.
- **`git status` for commands that discard work.** Many needless asks are `git checkout -- <file>`, `git reset --hard` and `git stash drop` that lose nothing. Claude Code's classifier sees `git status` for these; Ox could run it before asking the model.
- **Reworded `interferes` and `discards_work` questions** that refer to that list and to `git status`.
- **The instructions in force.** `gh pr merge` draws needless asks when the session's instructions never mention merging but its parent asked for it. Passing the parent's brief, or the full instruction files without the 24,000-character cap, may help.
- **Another model.** Perplexity Decider V1.3 ranked commands about as well as Drex Max in an earlier test and is free on OpenRouter.

#### Cost to test

Each variant needs rescoring. A sample of every blocked command, the current asks, and 1,000 random judged commands costs about $0.65 per variant with Drex Max.

### #510 — Name the sender of a message by agent name, not session title

https://github.com/kkestell/ox/issues/510 · label: enhancement

A message from one session to another is attributed by the sender's session title, so it reads as if a task were talking:

> **From Restore web UI and reach UI parity**
> Heads-up: the user is away and talking to us through the installed Ox …

The title describes the session's work and is written for the sidebar (`Stage: topic`, at most 48 characters). It is the wrong thing to name a speaker by.

#### Current behavior

- `agent.Input.FromLabel` and `agent.Report.FromLabel` carry `sess.labelLocked()`, the session's title (`internal/server/report.go`).
- Ox.app shows that label in the message and report rows (`Transcript.swift`, `TranscriptView.swift`).
- The model's input is headed `Message from Ox session <id> ("<title>")` (`messageHeading`, `docs/dev/protocol.md`).
- `create_session` already takes a `name` for a child (`store.Child.Name`), unique among its siblings, but nothing displays it. A top-level session has no name.

#### Proposal

Give every session an agent name, distinct from its title, and attribute messages and reports by that name.

- Title: what the session is doing. Shown in the sidebar and session header. Unchanged.
- Name: who the session is. Shown as the sender of a message or report in Ox.app and in the model's message heading.

#### Open questions

- Where a top-level session's name comes from: chosen by the user, given by `create_top_level_session`, or generated.
- Whether a name is unique per family, per workspace, or globally, and whether the existing child `name` rule (lowercase letters, digits, hyphens) carries over.
- Whether the sidebar shows the name alongside the title.
- The field's single name across protocol, store, Go, and Ox.app (`from_label` would become `from_name` or similar).

### #543 — Reclaim idle worktrees, manage worktree storage, and use APFS copy-on-write

https://github.com/kkestell/ox/issues/543 · label: enhancement

#### Motivation

Keeping a session's conversation should not require keeping its checkout on disk forever. Worktrees accumulate as sessions accumulate, even when the agents are parked and the work has been committed. Users need visibility into disk usage, a way to reclaim space without losing conversations or branches, and conservative automatic cleanup.

A local measurement during this discussion found 34 directories under Ox's worktree storage root reporting about 22 GiB of allocated space, with the largest reporting 8.3 GiB. Some directories are not obviously associated with current sessions. Build artifacts and local state account for much more of the space than tracked source files. These measurements are estimates, not guaranteed reclaimable bytes.

#### Worktree lifecycle and automatic reclamation

Treat a worktree as a reclaimable working copy, independently of session archival and deletion. Ox already removes worktrees when archiving, preserves their branches, and recreates checkouts on the next prompt after unarchiving. Extend that machinery so a session can remain available with its complete conversation history and no materialized checkout.

- Add a configurable inactivity retention period, provisionally seven days by default, with an option to disable automatic reclamation.
- Reclaim only when the entire session family is parked, the session is not pinned, and the worktree has been unused for the retention period. Track inactivity durably across daemon restarts.
- Preserve the actual branch (including renamed branches) and all committed work, even when not merged or pushed. Never remove a branch as part of reclamation.
- Refuse automatic reclamation for uncommitted changes, untracked files, detached HEAD, unpushed submodule commits, or any failed or uncertain safety check. Do not reclaim from under running agents or race a new prompt or child session starting.
- Git-clean is not necessarily safe to discard: ignored files may include databases, local settings, secrets, and other unique work. Define a conservative policy that distinguishes known disposable or reproducible files from potentially valuable ignored state; do not silently assume all ignored files are expendable. Explicit user reclamation can offer a clear confirmation when discarding such data.
- On the next prompt to a reclaimed session or its child, recreate the checkout at its original path from the preserved branch, including the usual `.worktreeinclude` handling. If the branch or repository is unavailable, fail clearly rather than silently resuming from unrelated HEAD. Keep the transcript available throughout.
- Only automatically reclaim Ox-managed worktrees. Never automatically remove a workspace, an externally managed worktree, or an unidentified directory.

#### Worktree management UI

Provide a dedicated **Worktrees** view on Mac and iPhone, with the live inventory supplied by the daemon on the host Mac.

- Display the owning session and workspace, path, estimated allocated size, last-used time, and Git status (including uncommitted/untracked changes, detached HEAD, and unavailable/unknown status). Show whether a worktree is currently materialized and why it is or is not eligible for automatic reclamation.
- Show total estimated usage and allow sorting by size, age, and Git status.
- Offer **Reclaim** for an individual worktree and **Reclaim All Eligible** for safe bulk cleanup, without archiving or deleting sessions. Use the same server-side safety rules as automatic cleanup; recheck before removal rather than trusting a stale UI result.
- Allow opening the owning session, copying its path, and revealing it in Finder on Mac.
- Identify orphaned/unrecognized directories in the worktree storage root separately. Surface their usage and status for inspection, but never infer ownership or automatically delete them based on location or name alone.
- Make the inactivity retention setting discoverable from the worktree view or settings.

Disk usage scans and Git status checks can be expensive. Keep them off the interactive session path, and show unavailable results honestly. On APFS, ordinary allocated-size accounting can count shared blocks in multiple clones; label per-worktree and aggregate values as estimates, not as the number of bytes deletion is guaranteed to free.

#### Reduce the cost of creating worktrees

macOS APFS supports copy-on-write file clones (`clonefile`, also available through `cp -c`). Cloned files are independently writable but initially share physical blocks, unlike hard links. This can reduce both creation time and initial disk use when source and destination are on the same supported filesystem.

- Start with `.worktreeinclude`: use copy-on-write cloning for regular files where supported, preserve independent writes and existing copy semantics, and use ordinary copies where cloning is unavailable (e.g. across volumes). Never use hard links for mutable working files.
- Investigate cloning tracked checkout files as a follow-up only if worthwhile. Git must still produce the exact requested commit, index, file modes, symlinks, and checkout/filter semantics, without copying dirty workspace content or weakening isolation. Git already shares the object database across worktrees.
- Encourage project-specific shared dependency and build caches outside individual worktrees where safe. Cloning existing files does not automatically deduplicate build artifacts generated independently after checkout. Do not share mutable build outputs in ways that compromise isolation.

#### Suggested delivery order

1. Worktree inventory and manual reclamation: visibility, size/status estimates, safety, and independent checkout lifecycle.
2. Conservative automatic reclamation with configurable retention.
3. APFS cloning of included files; evaluate tracked-file cloning separately.
4. Guidance for shared caches and disposable generated outputs.

The intended result is that users can retain hundreds of historical sessions without managing their checkouts by hand: recently used worktrees and those containing unfinished or unique work remain on disk; eligible idle checkouts can be recreated when needed.

### #552 — Edit settings in the web client and apply them on save

https://github.com/kkestell/ox/issues/552 · label: enhancement

`oxd` and `ox` read `config.json` only at startup, so any change to harnesses, models, defaults, titling, or `web_address` needs a restart. The settings screen (next milestone) should edit the configuration and apply it as soon as it is saved, without restarting `oxd` or `ox`.

### #565 — Add an interrupt_session tool for stopping a child session's turn

https://github.com/kkestell/ox/issues/565 · label: enhancement

A parent session has no way to stop a child that is working. `archive_session` refuses a busy family, and no Ox tool interrupts a session, so a parent watching a child go wrong has to wait for its turn to end or ask the user to stop it.

Add an `interrupt_session` tool that takes `session_id`, a child of the caller (the rule `send_message` and `archive_session` use), and an optional `message`. It works whatever the child is doing, including in the middle of a tool call:

- It stops the child's turn and the tools it is running, and drops its untaken inputs, as `session/interrupt` does.
- With `message`, it sends the message once the turn has ended, starting a new turn, as `send_message` does.
- It returns once the turn has ended, and once the message is queued if there is one.

The interrupted turn's report and any drop notices currently say the user stopped the session. When the parent interrupts the child, they should name the parent instead.

### #622 — Let a session message a top-level session it started

https://github.com/kkestell/ox/issues/622 · label: enhancement

A session that starts top-level sessions with `create_top_level_session` can't reach them afterwards: `send_message` refuses with `not a child of yours`. When a coordinator runs several lanes as top-level sessions, a lane that stalls, waiting on a corrected brief, a cleared gate, or a changed decision, stays stuck until the user pastes the message in by hand. Today that relay happened four times in one run.

A coordinator needs to send a message to a top-level session it started, the same way it messages a child. Its replies coming back as reports would also remove the need to poll status files.

### #632 — Cut repeated handoffs, status updates, and CI runs from parallel reviews

https://github.com/kkestell/ox/issues/632 · label: enhancement

The December 10 review and its follow-ups landed 16 PRs, from #607 through #627. Keep the independent review: it caught an approval test that could pass for the wrong reason in #627. What we can cut is the work of restating a settled decision, relaying it through a person, and getting the same change green against a moving `main`.

| Where effort went | What to change next run |
| --- | --- |
| **Writing and rereading.** Six area reports, a synthesis, and a refactor triage totaled 133,136 bytes. The first three parallel fixes (#607, #608, #609) then generated another 46,804 bytes across 12 briefs, plans, work logs, and reviews. Some overlap paid off: two reviewers independently found #608. | Keep independent discovery. After triage, hand off one finding with its evidence, scope, and acceptance test. If the fix is already specified, go straight to implementation and independent review. Add a separate plan only for an unresolved design choice. #615 is the pattern: measure first, then fix the fragment join (101 → 8 ms median), not pagination. |
| **Human relay.** #622 records four occasions when the user had to pass a message between sessions. A restart also left the coordinator to finish landing #617 and #618. Lane files, a central ledger, and GitHub all carried status. | Give each lane one owner and one durable status entry. Route blocks and completion to the coordinator (#622); ask the user for a decision, not to transport an answer. Derive PR and CI status from GitHub. |
| **Competing landings.** #613 had five hosted CI runs in 41 minutes: one failed on the lifecycle test later fixed by #621, then four passed as `main` moved. Linux and macOS jobs alone consumed **42.15 runner-minutes** across those runs ([first run](https://github.com/kkestell/ox/actions/runs/48648309941), [last run](https://github.com/kkestell/ox/actions/runs/48654930809)). That's total execution, not all avoidable waste and not 42 minutes of human waiting. Local suites also competed until #616 serialized them. | Keep implementation parallel. Give one ready PR at a time the final integration slot; run required checks on that candidate. Share local check results by tested tree and command rather than repeating them for each role. Don't waive protected CI or live contract checks: the landing check on #625 caught a real ordering bug. |
| **Coordinator churn.** During #626 the coordinator ran checks for a local one-test workaround, then replaced it with the shared fixture fix and ran validation again. It also announced the same pending CI and handoff states repeatedly, including when nothing required a decision. These were real commands and messages, not more defects found. | Settle the scope against other uses of the fixture before starting the broad suite. Use the narrow test while iterating; validate the finished patch. Notify on a decision, a failed check needing action, or a completed milestone—not every watcher wake. |
| **Lost failure evidence.** On #608 the shell omitted the assertion from a 139-second package failure. A 204-second diagnostic run found a different failure caused by its own file-permission settings. The original failure was never identified. | Save full test output on the first run. Return the failed test, assertion, tested revision, and artifact location to the session; keep passing output short. Preserve the original environment when diagnosing. |

**How to tell if this works:** on the next comparable run, count user relays, repeated checks on an unchanged tree, and CI runs per merged PR. Record per-stage token usage when the harness reports it. The byte counts above measure documents, not model tokens; repeated context is a plausible cost, not a measured bill.

### #679 — Apply Auto review to edits of Claude permission settings

https://github.com/kkestell/ox/issues/679 · label: bug

Treat edits to Claude's saved permission settings consistently across tools. A change that affects future approvals should be reviewed before it is applied.

Source: #489, finding `A8` (medium in the audit).

### #680 — Keep Auto's decision instructions separate from mutable task content

https://github.com/kkestell/ox/issues/680 · label: bug

Auto should distinguish policy instructions from project content that may change during a session. A task edit should not silently change the instructions that govern subsequent approval decisions.

Source: #489, finding `A15` (medium in the audit).

### #681 — Apply Auto's sensitive-read policy to Pi's built-in reader

https://github.com/kkestell/ox/issues/681 · label: bug

Reading a sensitive file should get the same Auto review regardless of whether Pi uses its reader or the shared shell tool. Ordinary project reads should keep their existing behavior.

Source: #489, finding `A11` (medium in the audit).

### #688 — Preserve already-written harness output when Ox quits

https://github.com/kkestell/ox/issues/688 · label: bug

Output the harness has already written can be omitted from the saved transcript if shutdown tears down delivery before the session consumes it. Preserve that output across a normal quit and reopen.

Source: #489, finding `B12` (low in the audit).

References at the revalidation baseline:

- [`internal/process/process.go:140-167`](https://github.com/kkestell/ox/blob/aa3a66f19f16f1def54532af57c76ab5fd0e4632/internal/process/process.go#L140-L167)

### #696 — Deleting an Ox session should not recreate its missing checkout folder

https://github.com/kkestell/ox/issues/696 · label: bug

When the checkout directory is already gone, deleting an Ox session should clean up Git's worktree record without recreating the directory the user removed.

Source: #489, finding `G1` (low in the audit).

References at the revalidation baseline:

- [`internal/server/worktree.go:464-470`](https://github.com/kkestell/ox/blob/aa3a66f19f16f1def54532af57c76ab5fd0e4632/internal/server/worktree.go#L464-L470)
- [`internal/server/worktree.go:496-511`](https://github.com/kkestell/ox/blob/aa3a66f19f16f1def54532af57c76ab5fd0e4632/internal/server/worktree.go#L496-L511)
