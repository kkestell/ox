---
name: ox-plan
description: Explore a code or behavior change and write a detailed implementation plan in Ox's records directory. Use for implementation planning, not standalone documentation edits. Never use it unless the user invokes it or explicitly asks for it, the checkout's `AGENTS.md` requires it, or a skill or orchestrating session the user started runs it.
argument-hint: "[bug report, improvement, or feature]"
---

Use this skill only when the user invokes it or explicitly asks for it, when the checkout's `AGENTS.md` requires it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative. Where this skill and the checkout's `AGENTS.md` disagree, `AGENTS.md` governs.

## Objective

Write a plan detailed enough that `/ox-work` carries it out without making a design decision. Do not change the code.

Plans live in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares. Paths such as `plans/` below are relative to it.

## Establish the work

1. Read `<feature_description> $ARGUMENTS </feature_description>`. If it is empty, reply that it names nothing to plan and stop.
2. The request is the requirement. When it reads two ways that lead to materially different changes and the code does not settle which, ask the user with the AskUserQuestion tool before planning, giving each reading and your recommendation. Otherwise plan it as written.

## Explore the code

3. Read the code to change, its callers and dependencies, nearby examples, public APIs, and tests. Read the checkout's `AGENTS.md` and the sections of the documents it names, such as an architecture document or a roadmap, that cover it. The plan keeps every rule they state.
4. Look beyond the files to change: whether the codebase already does this, whether an existing abstraction has the wrong shape for the change, and whether the change would extend the architecture naturally or sit bolted on. Follow an existing pattern when it is sound.
5. For a problem other software already solves, such as keeping a reader's place in a scrolling list, find what established apps use, check that it holds on every platform the change runs on, and plan on that. A decision the checkout's `AGENTS.md` makes a requirement is settled. Any other approach a developer document records for code that does not exist yet is not: research it like any other.
6. Confirm in the code each fact the plan relies on: that a function exists with the signature the plan uses, that state lives where the plan says, that a caller passes what the plan expects, and that an event arrives when the plan needs it. Cite each as `path:line` in Related code.

## Design

7. Settle every decision yourself. Choose the design that leaves the codebase simplest overall, which may rewrite an abstraction or delete code rather than make the smallest change.
8. Work out each of the following, and record it under Design, saying why when the change touches none of it:
   - **Ownership.** The one component that owns each piece of state and decides each rule the change adds or moves. Every other component derives from it or asks it. Where a thread, task, or goroutine owns the state, name it and the operations other code posts to it.
   - **Boundaries.** What crosses each interface the change touches, such as a protocol, a store, a child process, a package's public API, or a client's modules, and which side knows what. Where input is checked, once, and the type it is checked into.
   - **State.** Types for new or changed state that admit only valid values: fields valid only together, or only in one state, live in one value that exists only while they are valid, such as an enum variant or one member of a discriminated union. Name each state, the event that enters it, and the event that leaves it.
   - **Construction.** Where a type, an API, or an owner can make the wrong code impossible to write, plan that instead of a check, guard, or test that catches it.
   - **Performance.** The cost at realistic sizes, such as long transcripts, many sessions, and frequent updates, of each path the change puts work on: an owner's loop, store queries, protocol messages, and renders. State the cost when the change touches a hot path.
   - **Failures.** Each concrete failure, such as a child process exiting or a client disconnecting mid-request, and what the user sees. Handle rare cases, such as races and failures that coincide, the simplest reasonable way. Plan no fallbacks, retries, or recovery for failures that have not happened.
9. Plan the removal of every type, field, branch, and test the change makes dead.
10. List under Additions every new type, exported function or method, change to an exported interface, wire or prompt format, and harness hook the change adds, each with the requirement from the request or the checkout's `AGENTS.md` that it serves. Cut any addition that names none, and any whose requirement an existing mechanism, including the harness's own behavior, already meets.

## Write

11. Read this skill's `assets/_template.md` and use it to write the plan in `plans/`, creating the directory if it does not exist. Name the file `YYYY-MM-DD-NNN-slug.md`, using the next sequence for the day.
12. Write the Implementation plan as ordered tasks. Each task leaves the checkout building with its tests passing, names its files, and names each type, function, method, protocol field, store column, and component it adds, changes, or removes, with what each does in a sentence or two and the call sites it changes. Give proposed code for each new or changed type, interface, and signature. Give a function body only where its logic is the point, such as an invariant or an ordering between threads.
13. In the Test plan, make each case an assertion in an existing test whose setup already reaches it, and add a new test only when none does. Choose the cheapest layer that observes the behavior. Name the behavior each new test guards and why no existing test can carry it. Each new test fails on the code before the change. A change that replaces behavior replaces the tests of the old behavior.
14. List under Documentation updates each user guide and developer document that states a fact the change alters.
15. Use the same names in plan tasks, proposed code, comments, and documentation. Do not give one concept several names or give an existing term a new meaning.
16. Record under Decisions only choices the Design and tasks do not already explain. Do not repeat repository rules, standard validation commands, conversation history, rejected options, or work for a later change.
17. Do not review the plan yourself or ask another agent to review it.
18. Give the final response and stop.

## Final response

When the plan is written, reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the options you rejected, the code you explored, and the steps you took.

```markdown
Two to four sentences explaining, at a high level, what the code change does and how.

**Plan:** `~/.local/state/ox/agents/plans/YYYY-MM-DD-NNN-slug.md`

**Files:**

- `src/parser.rs` (modified)
- `src/tokens.rs` (created)

**Next:** `/ox-work ~/.local/state/ox/agents/plans/YYYY-MM-DD-NNN-slug.md`
```

Give the plan's absolute path. List every file the plan will create or modify, marked `(created)` or `(modified)`.
