---
name: ox-task
description: Carry one task through `/ox-plan`, `/ox-work`, and `/ox-review`, each run by its own Ox child session in the shared checkout; check the facts, and commit the task as one commit. Never use it unless the user invokes it or explicitly asks for it, the checkout's `AGENTS.md` requires it, or a skill or orchestrating session the user started runs it.
argument-hint: "[task description]"
---

Use this skill only when the user invokes it or explicitly asks for it, when the checkout's `AGENTS.md` requires it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative. Where this skill and the checkout's `AGENTS.md` disagree, `AGENTS.md` governs.

## Objective

Delegate each stage to its own child session and retain responsibility for the result. Judge nothing yourself that a stage judges: check the stages' reports against the result, and commit the completed task.

## Child sessions

Start each stage as a new child session with `create_session`, in this checkout. Use the harness, model, and effort the checkout's `AGENTS.md` assigns to the stage, and the table below for a stage it does not assign. You rate the task Easy, Medium, or Hard from its description, unless the description rates it, and judge each fix simple or complex. A Hard task spans several areas of the code or needs a design decision the codebase does not already settle.

| Stage | Harness | Model | Effort |
| ----- | ------- | ----- | ------ |
| Plan, Easy or Medium task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Plan, Hard task | `pi` | `openai/gpt-6.2-astra` | `high` |
| Work, Easy or Medium task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Work, Hard task | `pi` | `openai/gpt-6.2-astra` | `high` |
| Work, documentation task | `pi` | `openai/gpt-6.2-sol` | `high` |
| Review | `pi` | `openai/gpt-6.2-sol` | `high` |
| Fix, simple | `pi` | `openai/gpt-6.2-sol` | `high` |
| Fix, complex | `pi` | `openai/gpt-6.2-astra` | `high` |

A simple fix is a small, local change whose cause the finding already names, such as a token value or one condition. Anything else is complex.

Every stage session gets the appropriate message below and follows the installed skill it names. It may edit any file its task's tests and checks need. A stage session that needs the user's decision asks the user directly with the AskUserQuestion tool and carries out the answer, raising only what the task, the checkout's `AGENTS.md`, and the documents it names do not settle. For user assistance and image handling, follow the rules in the checkout's `AGENTS.md`.

Title each session `Stage: topic`, with Stage one of `Plan`, `Work`, `Review`, or `Fix`. All the sessions share the checkout; none gets its own worktree. Never send a finished session another task: a new stage, or another round of one, is a new session. Archive each finished session in the same turn that starts the next stage, or before the final response for the last stage.

Act on the delivered report and `git status --short`. Call `read_session` only when a fact needed to start the next stage is missing from that report and cannot be obtained from the plan, work log, or review. Open only the smallest part of the file that holds a required fact, such as the plan's Goal or the review's findings table. Never read a stage's transcript to follow its progress. Do not narrate routine orchestration.

After you start a session, end your turn and wait for its final response. A progress report, interruption, or request for a decision is not a completed stage. If the user also prompted the child, its final report may contain only a notice. Recover the missing handoff from the stage's record or, if necessary, its final reply using `read_session`. Do not advance until you have the stage's required outcome. Resolve correctable stage failures within the user's authorization. Ask the user with the AskUserQuestion tool when progress requires their decision or an external change.

## Start

1. Read `<task> $ARGUMENTS </task>`. If it is empty, reply that it names no task and stop.
2. Run `git status --short`. If anything is staged or changed, tell the user it would land in the commit and stop.
3. If the task changes only documentation, start one `Work: <topic>` session with the message below, and skip Plan, Implement, and Review. In Check the facts, require only that the staged change touches nothing outside the documents the task names and that the documentation formatter the checkout's `AGENTS.md` names, if any, leaves it unchanged. Then go to Commit, with the task's description as the subject. In the final response, omit the findings table and the line beginning `**Plan:**`.

   > <task>. Check each statement about the code against the code itself. Follow the documentation rules in the checkout's `AGENTS.md` and run the formatter it names, if any. Stage the documents, and reply with one or two sentences on what changed and the files you changed.

## Plan

4. Start the planning session with this message:

   > Run the installed `/ox-plan <task>`. When the plan is written, reply with that skill's final response.

5. Take the plan's path from the planner's response.
6. Read the plan's Additions before any code is written. Each entry must serve a requirement in the task or the checkout's `AGENTS.md`, and nothing in the request or the code may already meet that requirement, including the harness's own behavior the plan cites. If an entry fails, start a new planning session with the task, the plan's path, and the entries to cut and why; take its plan instead. When cutting one changes what the user sees, ask the user first with the AskUserQuestion tool.

## Implement

7. Start the work session with this message:

   > Run the installed `/ox-work <plan path>`. Build nothing the plan's Additions do not list. When the work is staged, reply with that skill's final response.

8. At the work session's first progress report, and at its final response, compare `git diff HEAD` with the plan's Additions. When the diff adds a type, exported function or method, change to an exported interface, wire or prompt format, or harness hook the Additions do not list, interrupt the session with `interrupt_session` and a message naming each one to delete.
9. Take the review scope from the Next line of its response.

## Review

10. Start the review session with this message:

   > Run the installed `/ox-review <review scope>`. Start no other sessions. When the review is written, reply with that skill's final response.

## Check the facts

11. Check what the stages report against the result. Judging the design and the code is the review's job:
    - Run the checks the checkout's `AGENTS.md` requires yourself, and keep the output of any failure, including the trace when the test runner writes one. If its rules require you to stop, follow them instead of starting Fix.
    - `git diff --cached` is the task's change. Read it and compare it with the stage reports. Resolve anything they do not explain before committing; do not include unrelated work.
    - The plan, the work log, and the review exist at the paths the stages reported.
    - The work log records the checks that ran and any verification left to the user.

## Fix

12. If a test fails or a check above fails, start a fix session with this message:

    > Fix these problems in the staged change for `<plan path, or the task>`: <failures and findings, with their evidence>. Read the plan, work log, and review first, where they exist. Stage the fixes, and reply with one or two sentences on what changed and the files you changed.

13. Then start a new review session on the fix, unless the fix changed only a few lines. Check the facts again. After two rounds of fixes, ask the user with the AskUserQuestion tool about the remaining problems.

## Commit

14. Commit everything staged in one commit. For a code change, use the plan's title as the subject; for documentation only, use the subject from step 3. The body is two or three sentences on what changed, taken from the sessions' responses.

## Final response

When the task is committed, reply in the form below and nothing else. Build it from the sessions' responses and the commit. Lead with the main point, write plainly, and leave out the steps you took.

```markdown
Two to four sentences saying what was built, how, and whether the task's goal is met.

**Surprises:**

- A departure from the plan or follow-up work the sessions reported.

| ID | Severity | Category    | Title                           | Location           |
| -- | -------- | ----------- | ------------------------------- | ------------------ |
| F1 | High     | Correctness | Parser drops the final token    | `src/parser.rs:42` |
| F2 | Low      | Readability | Stale comment on the token loop | `src/parser.rs:57` |

**Plan:** `~/.local/state/ox/agents/plans/YYYY-MM-DD-NNN-slug.md` · **Work log:** `~/.local/state/ox/agents/work/YYYY-MM-DD-NNN-slug.md` · **Review:** `~/.local/state/ox/agents/reviews/YYYY-MM-DD-NNN-slug.md`

**Commit:** `abc1234` · **Lines:** code +80 / −40 (net +40) · tests +40 / −5 (net +35)

**Files:**

- `src/parser.rs` (modified)
- `src/tokens.rs` (created)
```

Write `None.` under Surprises if the sessions reported none. The table is the review session's findings table, followed by any later review's; if there were no findings, replace the table with `No findings.` Count lines from the commit with `git show --numstat --format= HEAD`. Count lines in test files and in inline test modules as tests, and the rest as code. List every file in the commit, marked `(created)` or `(modified)`.
