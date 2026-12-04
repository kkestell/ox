---
name: ox-dev-plan
description: Plan a change to Ox, given a request, bug report, issue, or audit finding, and write the plan in `agents/plans/`. The plan settles every decision except product questions, which the user answers, and accounts for the functional requirements, state owners, harness behavior, and tests the change depends on. Use before implementing a code or behavior change to Ox, not for standalone documentation edits. Never use it unless the user, or an agent acting on the user's request, invokes it.
argument-hint: "[request, bug report, issue, or audit finding]"
---

Use this skill only when the user, or an agent acting on the user's request, invokes it. Never use it on your own initiative.

## Objective

Write a plan for one change to Ox without changing the code. Whoever implements the plan follows it directly, and `/ox-dev-review` checks the result against it.

## Child sessions

Start child sessions with Ox's `create_session` for research that is independent of your other reading and large enough to earn a fresh context. Start independent ones together. Good uses:

- Tracing a flow through code the plan touches but you will not otherwise read, such as how a request reaches the harness through every layer.
- Surveying every caller of a function, or every place a pattern or rule occurs, when the plan must account for all of them.
- Gathering the evidence behind an audit finding across past plans, reviews, and commits.
- Settling an assumption about Claude Code or Pi that `docs/harnesses/` does not record, with a small live probe using Haiku.

Brief each child as follows:

- Give it a question with a factual answer, the files and documents to start from, what you already know, and the form its answer should take.
- Tell it to answer by ending its turn, with its conclusion first, change no files except temporary ones it removes, and start no sessions of its own.
- End your turn until every child has answered. A child's answer arrives as a report holding the first 400 characters of its final reply; read a longer one in full with `read_session`.

A child's answer is evidence. Before you record a decision that rests on a fact a child reported, confirm the fact in the code. Once you have confirmed or decided a child's answer, archive the child with `archive_session`.

Keep this work in this session:

- Lookups you can finish in a few reads.
- Every decision, including which owner a state gets and how a rare case behaves.
- Product questions and every other exchange with the user. A child cannot reach the user.
- Writing the plan. No child writes, critiques, or reviews it, or any part of it (step 16).

## Establish the work

1. Run `git status`. If the checkout has uncommitted changes, stop and report them to whoever asked for the plan, as [the workflow](../../../agents/workflow.md#worktrees) describes. Then read `<request> $ARGUMENTS </request>`. If it is empty, ask the user what to plan and stop. If it names a GitHub issue, read it with `gh issue view`. If it names a finding in an audit in `agents/audits/`, read the finding; the change replaces its structure at every place the finding names.
2. Read `AGENTS.md`, `docs/functional-requirements.md`, and the open `bug` issues (`gh issue list --label bug`). Read the sections of `docs/architecture.md`, `docs/protocol.md`, and `docs/harnesses/` that cover the code the change touches.

## Explore the code

3. Read the code to change, its callers, nearby examples, and its tests. Look beyond the files to change: whether Ox already does this, whether an existing owner or abstraction has the wrong shape for the change, and whether the change extends the architecture or sits bolted on. Follow an existing pattern when it is sound.
4. Trace the change across every boundary it crosses: Ox.app, `oxd` connection, session goroutine, harness agent, and harness process. Name the owner of each piece of state it reads or writes. Treat the documented design as earlier choices, open to question: for each piece of state, list every component the docs or code say owns, holds, tracks, or decides it, find which component observes the events that change it, and ask which single owner would make the wrong states impossible to build. Plan for that owner, even when the docs name another.

## Settle the request

5. A plan covers one change, which lands as one pull request. If the request holds independent changes, or leaves open what the change should do, its scope, or its priorities, ask the user in one message, in terms of what they would see in Ox, with your recommendation, and wait. Plan once they answer.

## Decide

6. Settle every other decision yourself except product questions. A product question is a choice that changes what the user sees or does in everyday use of Ox. Internal design, which component owns a rule, protocol and data shapes, removing code that cannot run, and how rare cases behave are yours. Handle rare cases the simplest reasonable way; one becomes a product question only when it changes what the user sees in everyday use.
7. Choose the option that leaves Ox simplest overall, which may move ownership, rewrite an abstraction, or delete code rather than make the smallest change. Prefer a design in which wrong states cannot be represented over one that checks for them, as `AGENTS.md` ("Code") describes. When the change repairs a defect, plan the fix at its cause, as `AGENTS.md` ("Defects") says.
8. Account for each of these concerns the change touches, and record what it requires under Decisions:
   - **Requirements.** Each requirement in `docs/functional-requirements.md` the change touches, by its title, and how it holds through the whole lifecycle of a client's request: in flight, its reply lost, a reconnect, a second client acting on the same session, the process exiting or parking, and `oxd` running a client's independent requests in any order. Text the user typed is never lost or sent twice. Ox.app offers an action unless the state it has from `oxd` rules it out, and shows its result as soon as the user takes it, returning to `oxd`'s state with the error if `oxd` refuses it.
   - **Settings.** Launch flags, environment, and runtime changes leave the harness running with the model, effort, and permission mode Ox.app shows, and the intended account, including after a partial failure or restart. A setting the harness would silently ignore or default is refused.
   - **Settling.** Each wait the change adds, on a reply, a pipe, or a process, ends: by what it waits on or by a bound. Every path gives the request a result or an error, shown where the request was made.
   - **Process I/O.** The harness's output is read to its last line, including one that ends at EOF; its exit is seen even while a child holds its pipes; a failure reason on stdout or stderr reaches the request that failed.
   - **Construction.** Each invariant the change adds or relies on, and the type, owner, or single source that enforces it, so that no reader has to check it.
   - **Ownership.** For each state, timer, retry, lock, or stored field the change adds: its owner, the user-visible behavior that needs it, the races it brings, and its cleanup.
   - **Harness behavior.** Each assumption about the harness's output, ordering, timing, or flags, with the section of `docs/harnesses/` that records it. The plan handles every variant that section records. A new assumption about Claude Code or Pi becomes a live check task whose result goes into its document. Facts inferred from the harness follow [Code](../../../AGENTS.md#code).
   - **Trust boundaries.** For a change to a listener, a file path, a process environment, or a file outside Ox's own directories: who can reach it and what it can touch.
9. Choose the tests at the cheapest layer that observes each behavior:
    - Harness logic: `internal/claude`, `internal/pi`, or `internal/ur` tests that build state through `Send` and `Handle` with harness messages and assert through public methods, recorded updates, and bytes written. Process I/O uses a stand-in process.
    - Daemon behavior: `internal/server` tests that speak the protocol with the fake harness. A server path the fake harness does not reach needs the fake to reach it, or a live case.
    - Ox.app logic: `apple/Tests/OxKitTests` through `make kit-test`.
    - Real harness behavior: the live tests in `internal/server/live_test.go`.

    Put each case in an existing test whose setup already reaches it, and add a new test only when none does. A change that replaces behavior replaces the tests of the old behavior.

## Write

10. Read this skill's `assets/_template.md` and write the plan in `agents/plans/`, named `YYYY-MM-DD-<slug>.md`, where the slug is a few lowercase words naming the change, such as `session-worktrees`. Do not stage or commit it.
11. Make the plan proportional to the change: cover only the concerns it touches, at the length they need. Keep the plan to relevant code references, decisions that need explaining, tasks tied to files, names, and tests. Leave out repository rules, standard validation commands, conversation history, rejected options, and work for a later change.
12. Use the protocol's names in tasks, code, comments, and documentation. Do not give one concept several names or give an existing term a new meaning.
13. Under Requirement changes, give the exact text of each requirement the change adds, changes, or removes in `docs/functional-requirements.md`, including every requirement anywhere in that file whose text the change makes false: read the whole file and search it for each tool, setting, and behavior the change alters, not only the requirements the request names. Give each in that file's form: a short bold title, then one or two plain sentences about what the user relies on. What a requirement states, and when a change alters one, follow `AGENTS.md` ("Docs"). Write `None.` when nothing changes.
14. Under Documentation updates, name the document `AGENTS.md` assigns each other fact the change alters, and each other document that restates it, whose restatement becomes a link. Leave out documents whose facts do not change. The Goal links the issue the change resolves, if any.
15. Under Check your assumptions, list the product questions the request leaves open. Each requirement the plan adds, changes, or removes is one, quoting its old text, its new text, or both. Most plans have none, one, or two; write `None.` when nothing qualifies. Write each as the user experiences Ox: what the plan does that they will notice, and the alternative with what it would cost them, without code names.
16. Do not review the plan yourself or ask another agent to review it.

## Check your assumptions

17. If the list is `None.`, give the final response. Otherwise, present the entries to the user in one message, numbered, most consequential first, in the same form as in the plan. The user answers only the entries they want changed; the rest stand. Wait for the answer.
18. Edit the affected lines of the plan for each changed entry; do not rewrite the plan. Mark each entry kept or changed, and to what. If a change reopens a product question, present it the same way. Then give the final response.

## Final response

Reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the options you rejected, the code you explored, and the steps you took.

```markdown
Two to four sentences explaining, at a high level, what the change does and how.

**Plan:** `agents/plans/YYYY-MM-DD-<slug>.md`

**Requirements touched:** Stop, Lost connection

**Requirement changes:** added Retry a failed send; changed Stop.

**Files:**

- `internal/claude/claude.go` (modified)
- `apple/Sources/OxKit/Store.swift` (modified)
```

Name requirements by title. Write `None.` for Requirements touched or Requirement changes when there are none. List every file the plan will create or modify, marked `(created)` or `(modified)`.
