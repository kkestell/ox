---
name: ox-review
description: "Review code in staged changes, a diff, branch, commit, or specified files for ownership, boundaries, state design, correctness by construction, performance, and correctness; fix every finding; write a review in Ox's records directory; and stage the fixes. Do not use for plan critiques or standalone documentation reviews. Never use it unless the user invokes it or explicitly asks for it, the checkout's `AGENTS.md` requires it, or a skill or orchestrating session the user started runs it."
argument-hint: "[review scope]"
---

Use this skill only when the user invokes it or explicitly asks for it, when the checkout's `AGENTS.md` requires it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative. Where this skill and the checkout's `AGENTS.md` disagree, `AGENTS.md` governs.

## Objective

Review the code the user names, fix every finding, and stage the fixes. Judge the design first: who owns each fact, what crosses each boundary, whether the types admit invalid states, whether the code is correct by construction, and what it costs at realistic sizes. Then judge behavior.

Plans, work logs, and reviews live in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares. Paths such as `reviews/` below are relative to it.

Correctness matters for what happens in normal use. Handling every case that could occur does not.

This skill and `reviews/` are for code reviews. Plan critiques and standalone documentation reviews are outside its scope. Read plans and documentation as context for code under review.

## Choose what to review

1. Read `<review_scope> $ARGUMENTS </review_scope>`. Ask for clarification only when the answer would change what you review.
2. For staged changes, a diff, a branch, or a commit, inspect the changes and the code that calls or depends on them. For named files, directories, or the whole codebase, review that full scope. For a feature review, check other code the feature needs, even when it is outside the diff.
3. Read the requirements that define the behavior: the request, and the plan in `plans/` when the scope names one. Check that the change delivers the plan's Goal and keeps its Design, and report each gap as an `Intent` finding. A departure the work log explains is a finding only when the result is worse than the plan. A limitation the plan or work log records is never a finding.
4. Read the checkout's `AGENTS.md` and the sections of the documents it names, such as an architecture document or a roadmap, that cover the code under review.

## Review the design

5. Trace each piece of state the change adds, holds, or moves: where it is written, who reads it, and every update that changes it, including another client's actions that arrive as notifications. Check each of the following and each code rule the checkout's `AGENTS.md` states, and report what fails:
   - **Ownership.** Each fact has one source, and each rule is decided in one place, by the owner of the state; callers take its answer. A copy of a fact that one update can change without the other, a value stored that could be derived, or a rule decided in two places is a finding. State that a thread, task, or goroutine owns is touched only by that owner; other code posts an operation to it.
   - **Boundaries.** Each component does one job and knows only what its interface gives it. Input is checked once, at the boundary, into a type that holds only valid values. A dependency that points the wrong way, a detail that leaks across an interface, or a check repeated past the boundary is a finding.
   - **State.** Fields valid only together, or only in one state, live in one value that exists only while they are valid, such as an enum variant or one member of a discriminated union. Parallel booleans, optional fields that must be set together, sentinel values, and a status field beside fields it governs are findings when they admit a combination the code must guard against or could reach.
   - **Construction.** Where a type, an API, or an owner could make a defect impossible to write, a check, guard, comment, or test that catches it instead is a finding. So is an API that callers must use in an order it does not enforce, and a resource whose cleanup depends on every caller remembering it.
   - **Performance.** Work at realistic sizes, such as long transcripts, many sessions, and frequent updates: repeated scans or queries per item, work that grows with history on a per-event path, blocking I/O on an owner's loop, unbounded growth, protocol messages that resend unchanged state, and renders that redo work on every update.
   - **Simplicity.** Code that adds no required behavior: defensive or speculative checks, fallbacks, retries, and recovery for failures that have not happened, abstractions with one use, and code the change made dead. A new type, exported function or method, change to an exported interface, wire or prompt format, or harness hook that the plan's Additions do not list is a finding whatever its merits; its fix deletes it.
6. Report a design problem in code outside the change only when the change builds on it or makes it worse.

## Review the behavior

7. Trace behavior through callers, state changes, resource lifetimes, concurrency, and error paths. Judge implementation choices by their purpose and consequence. Do not treat a language feature or coding pattern as a defect on its own.
8. Run each test the change adds against the code before the change, in a temporary directory that holds the base revision, exported with `git archive`, and delete the directory afterwards. A new test that passes there checks nothing the change did: report it as a `Testing` finding and fix it by deleting the test or making it assert the change's behavior. A test that cannot build against the base revision, because it uses an interface the change adds, needs no run. A new test whose case an existing test's setup already reaches is also a `Testing` finding; fix it by moving its assertions into that test.

## Confirm

9. Confirm each finding before reporting it. For a bug, trace the code, reproduce the behavior, or run a focused check. For a design finding, show its concrete consequence: the invalid combination a type admits and the code that reaches it or must guard against it, the two places a fact lives and the update that changes one without the other, the detail that crosses a boundary and the component that now depends on it, or the hot path, the realistic input size, and the cost. If you cannot confirm a finding, leave it out. Do not report missing defensive code, and do not ask for tests of hypothetical edge cases.
10. Choose checks that fit the repository, and stay within the requested scope. Say when you reviewed only part of the code. Do not change the code under review until Fix. Revert any edit a check needs before you finish.

## Fix

11. Fix every finding by correcting or deleting code. Never build new mechanism in a fix: state, a branch for a case the plan and work log do not handle, or anything the plan's Additions do not list. When a finding needs one, leave it unfixed and mark it in the review as left for the user. A design finding's fix changes the design: move the fact to its owner, narrow the type, or change the API, and delete the guards and tests the new shape makes unnecessary. Decide each fix yourself, including how rare cases behave, such as a race, a crash, or failures that coincide; handle those the simplest reasonable way. Ask the user with the AskUserQuestion tool only when a fix would change what the user sees in everyday use and the request and plan do not settle it, as the user experiences the product, with a recommendation and without code names. If a required decision remains open, stop and report the blocker instead of handing off a completed review.
12. Validate the fixes with every check the checkout's `AGENTS.md` requires, under its rules for tests and for working with the user. Fix failures before continuing.

## Report

13. Read this skill's `assets/_template.md` and use it to write the review in `reviews/`, creating the directory if it does not exist. Name the file `YYYY-MM-DD-NNN-slug.md`, using the next sequence for the day.
14. State the scope, the plan you checked against if any, and significant gaps in coverage. Give every finding an ID in severity order, most severe first, and list it in the summary table. Give each finding its own section with its severity, category, source location, what can happen, the evidence, and the fix, including any decision the user made. Record the checks you ran. If there are no findings, say so. End with a short verdict.

## Stage

15. Stage the fixes. Do not stage anything else. Do not commit.
16. Give the final response and stop.

## Final response

When the review is written and the fixes are staged, reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the checks that passed, the suspected problems you ruled out, and the steps you took.

```markdown
One or two sentences giving the verdict and the number of findings by severity.

| ID | Severity | Category  | Title                                   | Location                       |
| -- | -------- | --------- | --------------------------------------- | ------------------------------ |
| F1 | High     | State     | Turn state admits a result with no turn | `internal/server/turn.go:42`   |
| F2 | Medium   | Ownership | Client recomputes the server's queue    | `cmd/ox/web/src/queue.ts:88`   |

**Review:** `~/.local/state/ox/agents/reviews/YYYY-MM-DD-NNN-slug.md` · **Lines:** code +80 / −40 (net +40) · tests +30 / −10 (net +20)

**Files:**

- `internal/server/turn.go` (modified)
- `cmd/ox/web/src/queue.ts` (modified)
```

The table lists every finding, most severe first. If there are none, replace the table with `No findings.` Give the review's absolute path. Count the lines of the change under review including its fixes. For staged changes use `git diff --cached --numstat`; for a branch or commit compare the review base to the fixed result, excluding unrelated edits. Count lines in test files and in inline test modules as tests, and the rest as code. List every file the review's fixes created or modified, marked `(created)` or `(modified)`.
