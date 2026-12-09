---
name: ox-task
description: Carry one task of the web client rewrite through `/ox-plan`, `/ox-work`, and `/ox-review`, each run by its own Ox child session in the shared checkout; check the facts, and commit the task as one commit. Use as a milestone orchestrator running `/ox-milestone`. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[task description naming its milestone file, rules, and scenes]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Delegate each stage to its own child session and retain responsibility for the result. Judge nothing yourself that a stage judges: check the facts the stages report, and commit the completed task.

## Child sessions

Start each stage as a new child session with `create_session`, in this checkout, with the harness, model, and effort below. The task description rates the task Easy, Medium, or Hard; you judge each fix simple or complex.

| Stage | Harness | Model | Effort |
| ----- | ------- | ----- | ------ |
| Plan, Easy or Medium task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Plan, Hard task | `pi` | `openai/gpt-6.2-astra` | `high` |
| Work, Easy or Medium task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Work, Hard task | `pi` | `openai/gpt-6.2-astra` | `high` |
| Work, documentation task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Review | `pi` | `openai/gpt-6.2-sol` | `high` |
| Visual | `pi` | `openai/gpt-6.2-sol` | `high` |
| Fix, simple | `pi` | `openai/gpt-6.2-sol` | `high` |
| Fix, complex | `pi` | `openai/gpt-6.2-astra` | `high` |

A simple fix is a small, local change whose cause the finding already names, such as a token value or one condition. Anything else is complex.

Every stage session, on either harness, gets the appropriate message below and follows the installed skill it names. It may edit any file its task's tests and checks need. A stage session that needs the user's decision asks the user directly with the AskUserQuestion tool and carries out the answer, raising only what the milestone files, `docs/dev/web-ui/reference/README.md`, `AGENTS.md`, and `docs/dev/architecture.md` do not settle.

Title each session `Stage: topic`, with Stage one of `Plan`, `Work`, `Review`, `Visual`, or `Fix`. All the sessions share the checkout; none gets its own worktree. Never send a finished session another task: a new stage, or another round of one, is a new session. Archive each finished session in the same turn that starts the next stage.

Act on the delivered report and `git status --short`. Call `read_session` only when a fact needed to start the next stage is missing from that report and cannot be obtained from the staged artifacts. Open only the smallest part of the file that holds a required fact, such as the plan's Check your assumptions or the review's findings table. Never read a stage's transcript to follow its progress. Do not narrate routine orchestration; the waiting line and final task report suffice.

After you start a session, end your turn and wait for its final response. Resolve correctable stage failures within the user's authorization; ask the user with the AskUserQuestion tool only when progress requires their decision or an external change.

## Start

1. Read `<task> $ARGUMENTS </task>`. If it is empty, reply that it names no task and stop. Read the milestone file it names.
2. Run `git status --short`. If anything is staged or changed, tell the user it would land in the commit and stop.
3. If the task asks only for a visual check, go to Visual check. With no findings, give the final response without committing. With findings, ask the user with the AskUserQuestion tool which to fix; the ones the user approves are the only work: go to Fix, and in Check the facts, require only the fix's review, not a plan or work log.

   If the task changes only documentation, start one writing session with the message below, and skip Plan, Implement, Review, and Visual check. In Check the facts, require only that the staged change touches nothing outside the documents the task names and that `make format-docs` leaves it unchanged. Then go to Commit, with the task's description as the subject. In the final response, drop the findings table, Visual, and the documents line.

   > <task>. Check each statement about the code against the code itself. Follow the Docs rules in `AGENTS.md`. Run `make format-docs`, stage the documents, and reply with one or two sentences on what changed and the files you changed.

## Plan

4. Start the planning session with this message:

   > Run the installed `/ox-plan <task>`. Record each answer the user gives you under "Decisions made during the build" in the milestone file it belongs to, and stage that file. When the plan is staged, reply with that skill's final response.

5. If its response is `/ox-plan`'s missing-brief response, archive the session. When the task is too broad, split it, carry out its first part from step 4, and report the rest in your final response. Take the plan path from its response.

## Implement

6. Start the work session with this message:

   > Run the installed `/ox-work <plan path>`. When the work is staged, reply with that skill's final response.

7. Take the review scope from the Next line of its response.

## Review

8. Start the review session with this message:

   > Run the installed `/ox-review <review scope>`. Start no other sessions. When the review is staged, reply with that skill's final response.

## Visual check

9. Only the milestone's closing check runs a visual session. Start it with this message:

   > Run `make compare ONLY="<scenes>"`, and record its exit status and every problem it prints. Read each scene's side-by-side once against its reference, and open its overlay only for a difference you suspect, under `docs/dev/web-ui/reference/README.md` and `<milestone file>`. Judge only <what this task delivers, plus anything earlier tasks built that this task broke; or, for the milestone's closing check, everything that milestone and earlier milestones build>. Go through every element of every side-by-side, and record every finding. Record only what a person would notice comparing the two side by side: an element, icon, border, band, background, or state that is missing or wrong, the hierarchy, or proportions far off. <For a task: A shade slightly off from its reference is not a finding. For the closing check: Also record each color that differs from its reference, with both values.> Differences in position, gap, or line break are not findings. Edit nothing. Write the exit status, a table of findings with columns ID, Scene, Platform, Scheme, and Finding, or `No findings.`, and the paths of the side-by-sides you read to `.state/compare/<milestone file name>-findings.md`. Reply with only the exit status, that path, and the number of findings.

## Check the facts

10. Check what the stages report, without reviewing the code or reading the captures yourself:
    - Run the tests the change can break yourself, as `AGENTS.md` says, rather than relying on a stage's report. They pass. A test that fails and then passes on its one rerun is flaky: save the failing run's trace before the rerun, and fix the test with Fix when its fix leaves product behavior as it is; otherwise ask the user with the AskUserQuestion tool, giving the trace.
    - In the closing check, the visual session's `make compare` exited zero, and its findings file lists a side-by-side for every scene you named, on each platform the scene lists.
    - `git diff --cached --name-only -- . ':(exclude).agents'` lists code changes, unless a visual-check task found nothing.
    - The plan, a work log in `.agents/work/`, and a review in `.agents/reviews/` exist and are staged.
    - When the task changed the phone layout, the work log records the check in Safari in the iOS Simulator.

## Fix

11. If a test fails, a check above fails, or the closing check's findings the user approved need fixing, start a fix session with this message:

    > Fix these problems in the staged change for `<plan path, or the task>`: <failures and findings, with their evidence>. Read the plan, work log, and review first, where they exist. Stage the fixes, and reply with one or two sentences on what changed and the files you changed.

12. Then start a new review session on the fix, unless the fix changed only a few lines. No fix gets a visual recheck: the user judges the closing check's fixes in the client. Check the facts again. After two rounds of fixes, ask the user with the AskUserQuestion tool about the remaining problems.

## Commit

13. Commit everything staged in one commit. The subject is the plan's title, its first line, or for a visual-check task `Fix what the visual check of <milestone> found`. The body is two or three sentences on what changed, taken from the sessions' responses.

## Final response

When the task is committed, reply in the form below and nothing else. Build it from the sessions' responses and the commit. Lead with the main point, write plainly, and leave out the steps you took.

```markdown
Two to four sentences saying what was built, how, and whether the task's goal is met.

**Surprises:**

- A departure from the plan, a split-off part of the task, or follow-up work the sessions reported.

| ID | Severity | Fix   | Title                           | Location           |
| -- | -------- | ----- | ------------------------------- | ------------------ |
| F1 | High     | Fixed | Parser drops the final token    | `src/parser.rs:42` |
| F2 | Low      | Fixed | Stale comment on the token loop | `src/parser.rs:57` |

**Visual:** `parity-sidebar-marks` desktop and phone; one finding fixed.

**Plan:** `.agents/plans/YYYY-MM-DD-NNN-slug.md` · **Work log:** `.agents/work/YYYY-MM-DD-NNN-slug.md` · **Review:** `.agents/reviews/YYYY-MM-DD-NNN-slug.md`

**Commit:** `abc1234` · **Lines:** code +80 / −40 (net +40) · tests +40 / −5 (net +35)

**Files:**

- `src/parser.rs` (modified)
- `src/tokens.rs` (created)
```

Write `None.` under Surprises if the sessions reported none. The table is the review session's findings table, followed by any later review's; if there were no findings, replace the table with `No findings.` Write `Visual: closing check only.` for any other task. Drop the documents that a visual-check task has none of. Count lines from the commit, excluding `.agents/`, with `git show --numstat --format= HEAD -- . ':(exclude).agents'`. Count lines in test files and in inline test modules as tests, and the rest as code. List every code file in the commit, marked `(created)` or `(modified)`.
