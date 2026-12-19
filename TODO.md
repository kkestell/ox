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

### #552 — Edit settings in the web client and apply them on save

https://github.com/kkestell/ox/issues/552 · label: enhancement

`oxd` and `ox` read `config.json` only at startup, so any change to harnesses, models, defaults, titling, or `web_address` needs a restart. The settings screen (next milestone) should edit the configuration and apply it as soon as it is saved, without restarting `oxd` or `ox`.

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

