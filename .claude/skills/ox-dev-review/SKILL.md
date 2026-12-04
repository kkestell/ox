---
name: ox-dev-review
description: Review Ox code in uncommitted changes, a commit, a branch, a pull request, or named files, against its plan, Ox's functional requirements, and `AGENTS.md`, and write the review in `agents/reviews/`, marking each confirmed finding to fix or to record, and each rejected one with its reason. Fixes nothing. Run again with an existing review to verify the fixes made for it. Do not use for plan critiques or standalone documentation reviews. Never use it unless the user, or an agent acting on the user's request, invokes it.
argument-hint: "[review scope or pull request, and the plan it implements, or verify <review path>]"
---

Use this skill only when the user, or an agent acting on the user's request, invokes it. Never use it on your own initiative.

## Objective

Review the code and write a review that tells whoever implemented it exactly what to change. Give every finding one action, `Fix`, `Record`, or `Rejected`, as `AGENTS.md` ("Defects") defines the outcomes. The implementer opens the `bug` issue of a `Record` finding, and a `Rejected` finding's reason is recorded so it is not raised again.

Change no code, tests, or documentation, and stage or commit nothing. Edit only the review file. Start other agents only as [Child sessions](#child-sessions) describes.

## Child sessions

The review is proportional to the change, and this session reviews it alone. Only when the change crosses several state owners, start a concern reviewer for each concern below that the change reaches too deeply to check alongside the others, as child sessions started concurrently with Ox's `create_session` on this session's model and effort. Each one gives a single concern its whole attention:

- **Lifecycle:** `Requirements`, `Ownership`, `Settling`. It lists every asynchronous edge the change adds or alters: a request and its reply, an event, a stream opening or closing, a timer, a process exit, a child report. For each edge it checks the states normal use puts it in: a reconnect, navigation away and back, and the session parking. It skips orderings and failures that only an injected fault produces.
- **Boundaries:** `Settings`, `Process I/O`, `Claude Code`, `Security`, `Correctness`. It checks every input the change reads from outside Ox's code, such as Claude's output, Git's output, files on disk, the environment, configuration, and a client's requests, against each form that input takes in normal use, such as a user's Git settings, a symlink, a file at a stated limit, and output that ends at EOF.
- **Construction:** `Construction`, `Simplicity`, `Testing`, `Conventions`, `Documentation`.

Start a further child for a suspected finding whose confirmation needs a long reproduction, such as a stand-in `claude` script or a probe against built binaries on a temporary socket.

Brief each child as follows:

- Give it the base revision, the revision or working tree under review, the plan's path when there is one, and its concern or suspected finding with the categories from step 5 that apply. Give it nothing else, so it reads the code without the implementer's account or your suspicions.
- Tell it to report each suspected finding with its location, the steps a user takes in normal use to reach it, and the evidence that confirms it, and to propose no action. A concern reviewer also lists the edges or inputs it checked.
- Tell it to change no files except temporary ones it removes, reply with `send_message`, and start no sessions of its own.
- End your turn until every child has answered.

A child proposes findings, and you decide them. Confirm every finding a child reports yourself, as step 6 describes, and give it its action. Once you have decided a child's findings, archive the child with `archive_session`.

Keep this work in this session:

- The plan's intent and the word-for-word requirements diff.
- Product questions to the user.
- Running the checks at step 8.
- Verifying fixes, which works from the review's own findings.
- Writing the review.

## Choose what to review

1. Read `<review_scope> $ARGUMENTS </review_scope>`. If it asks to verify an existing review, go to [Verify fixes](#verify-fixes). Ask the user only when the answer would change what you review.
2. For uncommitted changes, a commit, or a branch, review the changes and the code that calls or depends on them. For a pull request that did not come through the workflow, such as another agent's or a contributor's, read it with `gh pr view` and `gh pr diff`, and review it in its worktree or in one made with `gh pr checkout <number> --worktree ~/.local/share/ox/worktrees/<branch>`. For named files, review those files in full. The base revision is `git merge-base origin/main HEAD` for uncommitted changes, a branch, or a pull request, and the commit's parent for a commit. Record it and the state of the working tree you reviewed.
3. Read `AGENTS.md`, `docs/functional-requirements.md`, and the open `bug` issues (`gh issue list --label bug`). Read the sections of `docs/architecture.md`, `docs/protocol.md`, and `docs/harnesses/claude-code.md` that cover the code under review. If the scope names a plan in `agents/plans/`, read it: its Goal, its Requirement changes, and its settled Check your assumptions entries are the requirements. Its Decisions are claims the review checks under `Construction`.

## Review

4. Trace behavior through callers, state owners, resource lifetimes, and tests. Judge implementation choices by their purpose and consequence. Do not treat a language feature or coding pattern as a defect on its own.
5. Check the code for each of these categories the scope reaches. Check `Intent` yourself, and the rest yourself or through the concern reviewers you started:
   - **Intent.** The change delivers the plan's Goal, keeps the user's answers, and stays within it. Behavior the user can observe changes only as the plan's Requirement changes say, and `docs/functional-requirements.md` carries exactly those changes, word for word. Observable behavior that changes without a requirement change, and a requirement edit the plan does not make, are findings.
   - **Requirements, Settings, Settling, Process I/O.** Each holds as step 8 of `.claude/skills/ox-dev-plan/SKILL.md` defines it, in the code and in the states normal use puts a client's request in, such as a reconnect and the session parking. Cite a requirement by title.
   - **Ownership.** State is changed only by its owner: the session goroutine in `oxd`, the `Store` in Ox.app. Each new state, timer, retry, lock, or stored field is needed by a user-visible behavior, and its races and cleanup are accounted for, as `AGENTS.md` ("Defects") judges races.
   - **Construction.** The code the change adds cannot build a state the design forbids, as `AGENTS.md` ("Correct by construction") describes. Findings include fields valid only in one state held beside a flag or as zero values every reader checks, one fact stored in two places and kept in sync, a rule each caller decides for itself, input checked again past its boundary, and, in Swift, optional fields where an enum with associated values fits. For each state the change or its plan's Decisions give an owner, derive the owner yourself from the events that change the state, without the plan's reasoning, and list every other path in the code that creates, publishes, or ends the same state. A Decision whose owner differs from the one you derive, or a sibling path that keeps a rule the change replaces or breaks one the change relies on, is a finding.
   - **Claude Code.** Each assumption about Claude's output, ordering, timing, or flags matches `docs/harnesses/claude-code.md` and handles every variant it records, or has a live check. A fact inferred from Claude's tool calls or hooks names the event that clears it. Updates are attributed to the turn that produced them.
   - **Security.** Listeners, file paths, process environments, and files outside Ox's own directories admit only the user and touch only what Ox owns.
   - **Correctness.** Other required behavior: results, state changes, and error reporting.
   - **Testing.** Each behavior the change adds or fixes has a test at the cheapest layer that observes it. Tests use the public interface of the code they test, and a live check waits for the event it claims to test, not an earlier one.
   - **Simplicity.** Code that adds no required behavior, including speculative fallbacks, retries, and recovery for failures that have not happened.
   - **Conventions.** The rules in `AGENTS.md`, such as one name per field and log lines that name the session.
   - **Documentation.** Each changed fact is stated only by the document `AGENTS.md` assigns it, other documents link to it, and no document contradicts the code.
6. Confirm each suspected finding by tracing the code, reproducing it, or running a focused check: a stand-in `claude` script, or a probe against built binaries on a temporary socket and database. A finding only Ox.app shows is confirmed by one focused UI test, started only while no other session's UI tests run. Report missing handling only when a requirement or a failure normal use reaches needs it. Do not ask for tests of hypothetical cases. Leave out what you cannot confirm. Reject a finding whose trigger needs an injected fault, a contrived action, or an unusual environment, with that reason. Revert every edit a check needs before you finish.

   Settle each finding with the cheapest evidence that decides it: the source first, then one reproduction. Run a check only when its result could change the finding or its action. One reproduction confirms an intermittent failure; the review states it as intermittent, without a measured rate. Whether a failure predates the change comes from the diff: a failure in code the change leaves untouched predates it, and becomes a `Record` finding that does not block the change. A live check against Claude Code or OpenRouter spends the user's money and minutes, so it runs once for step 8 and once more only to reproduce a finding.
7. Skip the defects open `bug` issues record, and check the issues the change resolves, as `AGENTS.md` ("Defects") says.
8. Take the checks from the Checks in `/ox-dev-work`'s final response: each check `AGENTS.md` ("Verification") requires for the change ran on the final tree and passed. A required check that is missing, failed at a line the change reaches, or did not run is a finding; a look at Ox.app counts as run only with its screenshot, which you read. A failure at a line the change does not reach is handled as `AGENTS.md` ("Verification") says. A check the final response reports as run and passed counts as run. Run a required check yourself only when the final response does not report it, and another suite only to confirm or reject a finding, as step 6 describes.

## Write the review

9. Give each finding its action, as the Objective defines them. When the right fix raises a product question, a choice that changes what the user sees or does in everyday use that the plan and the user's answers do not settle, ask the user, one focused question at a time: what they would see happen, the options as they would experience them, and your recommendation, without code names. Wait for the answer, and make it the finding's `Fix`. Design, interface, and internal behavior choices, and how a rare case behaves, are yours; severity, size, and file count alone do not make a product question.
10. Read this skill's `assets/_template.md` and write the review in `agents/reviews/`, named `YYYY-MM-DD-<slug>.md`, where the slug is its plan's, or a few lowercase words naming what it reviews.
11. For each `Fix`, state the change to make at the cause, and the test to keep: its layer, the behavior it guards, and the existing test that should carry it when one already reaches the case. For each `Record`, state the `bug` issue to open: its worst cost, how it was confirmed, and what it waits on. For a fix the user decided, state their decision.
12. Give the final response and stop.

## Verify fixes

Run this when asked to verify the fixes for an existing review.

13. Read the review. Inspect the changes made since it was written, and the code each `Fix` and `Record` finding names.
14. For each `Fix` and `Record` finding, confirm from the source that the change addresses its cause, and that its test exists and passes, from the implementing session's reported run of the suite that holds it. Run the suite yourself only when that report is missing. A `Record` finding is resolved by its `bug` issue. Mark each finding `Resolved` or `Open`, with the evidence. Do not raise a `Rejected` finding again.
15. Review the changes made since the review as in [Review](#review), for regressions and new defects, and apply step 8 to the final response of the fixes. Add each new finding with the next ID and its action.
16. Add a verification round to the review: the revision you checked, each finding's status, the new findings, and the checks run. Then give the final response and stop.

## Final response

Reply in the form below and nothing else, for a review and for a verification. Lead with the main point, write plainly, and leave out the checks that passed, the suspected findings you ruled out, and the steps you took.

```markdown
One or two sentences: the verdict, and the number of findings by action and, after verification, by status.

| ID | Severity | Action   | Status | Title                                | Location                    |
| -- | -------- | -------- | ------ | ------------------------------------ | --------------------------- |
| F1 | High     | Fix      | Open   | Socket accepts another user's client | `cmd/oxd/main.go:41`                   |
| F2 | Low      | Rejected | —      | Reconnect reloads every history      | `apple/Sources/OxKit/Store.swift:285` |

**Review:** `agents/reviews/YYYY-MM-DD-<slug>.md`

**Views changed:** the session view, the new-session view.

**Blocked:** `make live`: the command's error.

**Verdict:** Fixes needed. (or: Ready to commit. or: Blocked.)
```

List every finding, most severe first; if there are none, replace the table with `No findings.` List under Views changed the Ox.app views the change touches, for the user to judge how they look, and omit the line when there are none. Omit Blocked when every check ran. The verdict is `Ready to commit` only when every `Fix` and `Record` finding is `Resolved` and every required check ran and passed; a blocked check makes it `Blocked`, with the command and its error for the user.
