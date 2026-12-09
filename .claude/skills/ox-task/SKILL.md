---
name: ox-task
description: Carry one task of the web client rewrite through `/ox-plan`, `/ox-work`, and `/ox-review`, each run by its own Ox child session in the shared checkout; check the facts, and commit the task as one commit. Use as a task orchestrator started by `/ox-build`, or for the closing check `/ox-milestone` runs. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[task description naming its milestone file, rules, and scenes]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Delegate each stage to its own child session and retain responsibility for the result. Judge nothing yourself that a stage judges: check the facts the stages report, and commit the completed task.

Ask the user nothing directly. Whenever your turn ends while a stage session runs, end it with one line, `Waiting: <stage> for <task>`. When a decision or a blocker needs the user, end your turn with a line beginning `Decision:` that gives the question, its options, and your recommendation within its first 400 characters; the session that started you asks the user and sends you the answer. Raise only what the milestone files, `docs/dev/web-ui/reference/README.md`, `AGENTS.md`, and `docs/dev/architecture.md` do not settle.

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
| Fix, simple | `claude` | `claude-sonnet-5-5` | `high` |
| Fix, complex | `pi` | `openai/gpt-6.2-astra` | `high` |

A simple fix is a small, local change whose cause the finding already names, such as a token value or one condition. Anything else is complex.

No stage session asks the user. Pi sessions cannot load skills or ask the user. Point a Pi session at the skill's file instead, and give it an exact, bounded assignment: the files and behavior in scope, what it may edit and run, no other sessions, when to stop, and what to report. It leaves any decision for the user unmade and lists it in its response as `Needs decision`, with the question, its options, and its recommendation. Bring each one to the user in a `Decision:` line, and carry the answer out with Fix. Check a Pi session's claims against the staged diff before relying on them.

Title each session `Stage: topic`, with Stage one of `Plan`, `Work`, `Review`, `Visual`, or `Fix`. All the sessions share the checkout; none gets its own worktree. Never send a finished session another task: a new stage, or another round of one, is a new session. Archive each finished session in the same turn that starts the next stage.

Never call `read_session`. Act on the first 400 characters of a session's report and on `git status --short`, and open only the file that holds a fact you need, such as the plan's Check your assumptions or the review's findings table.

Tell each Claude session, in its first message, to ask the user nothing and to list each decision its skill would ask the user for as `Needs decision`, only for decisions the milestone files, `docs/dev/web-ui/reference/README.md`, `AGENTS.md`, and `docs/dev/architecture.md` do not settle. After you start a session, end your turn and wait for its final response. Resolve correctable stage failures within the user's authorization; bring the user a blocker only when progress requires their decision or an external change.

## Start

1. Read `<task> $ARGUMENTS </task>`. If it is empty, reply that it names no task and stop. Read the milestone file it names.
2. Run `git status --short`. If anything is staged or changed, tell the user it would land in the commit and stop.
3. If the task asks only for a visual check, go to Visual check. With no findings, give the final response without committing. With findings, bring them to the user in a `Decision:` line; the ones the user approves are the only work: go to Fix, and in Check the facts, require only the fix's review, not a plan or work log.

   If the task changes only documentation, start one writing session with the message below, and skip Plan, Implement, Review, and Visual check. In Check the facts, require only that the staged change touches nothing outside the documents the task names and that `make format-docs` leaves it unchanged. Then go to Commit, with the task's description as the subject. In the final response, drop the findings table, Visual, and the documents line.

   > <task>. Check each statement about the code against the code itself. Follow the Docs rules in `AGENTS.md`. Run `make format-docs`, stage the documents, and reply with one or two sentences on what changed and the files you changed.

## Plan

4. Start the planning session with this message:

   > Read `.claude/skills/ox-plan/SKILL.md` and follow it to plan <task>. <The bounded assignment.> When the plan is staged, reply with that skill's final response.

5. If its response is `/ox-plan`'s missing-brief response, archive the session. When the task is too broad, split it, carry out its first part from step 4, and report the rest in your final response. When it leaves a product question nothing settles, bring it to the user in a `Decision:` line, add the answer under "Decisions made during the build" in the milestone file it belongs to, and stage that file. The task is planned once: the work session's message carries the answer, and where the answer differs from the plan's recommended option, the change it makes. If the planning session reports that the code makes a rule of a milestone file unworkable, bring that to the user the same way. Take the plan path from its response.

## Implement

6. Start the work session with this message:

   > Run `/ox-work <plan path>`. When the work is staged, reply with `/ox-work`'s final response.

   For a Pi work session, send instead:

   > Read `.claude/skills/ox-work/SKILL.md` and follow it to implement `<plan path>`. <The bounded assignment.> When the work is staged, reply with that skill's final response.

7. Take the review scope from the Next line of its response.

## Review

8. Start the review session with this message:

   > Read `.claude/skills/ox-review/SKILL.md` and follow it to review <review scope>. Edit only to fix findings in that scope and to write and stage the review. Start no other sessions. Leave each finding that needs the user's decision unfixed, and list it in your response as `Needs decision` with the question, its options, and your recommendation. When the review is staged, reply with that skill's final response.

   Bring each `Needs decision` finding to the user in a `Decision:` line, and carry the answers out with Fix.

## Visual check

9. Only the milestone's closing check runs a visual session. Start it with this message:

   > Run `make compare ONLY="<scenes>"` and report its exit status and every problem it prints. Read each side-by-side and overlay it writes against its reference, under `docs/dev/web-ui/reference/README.md` and `<milestone file>`. Judge only <what this task delivers, plus anything earlier tasks built that this task broke; or, for the milestone's closing check, everything that milestone and earlier milestones build>. Go through every element of every side-by-side before you reply, and report every finding in this one reply. Report only what a person would notice comparing the two side by side: an element, icon, border, band, background, or state that is missing or wrong, the hierarchy, or proportions far off. <For a task: A shade slightly off from its reference is not a finding. For the closing check: Also report each color that differs from its reference, with both values.> Differences in position, gap, or line break are not findings. Edit nothing. Reply with the exit status, then a table of findings with columns ID, Scene, Platform, Scheme, and Finding, or `No findings.`, then the paths of the side-by-sides you read.

## Check the facts

10. Check what the stages report, without reviewing the code or reading the captures yourself:
    - Run the tests the change can break yourself, as `AGENTS.md` says, rather than relying on a stage's report. They pass. A test that fails and then passes on its one rerun is flaky: stop and bring it to the user with the failing run's trace.
    - In the closing check, the visual session's `make compare` exited zero, and it read a side-by-side for every scene you named, on each platform the scene lists.
    - `git diff --cached --name-only -- . ':(exclude).agents'` lists code changes, unless a visual-check task found nothing.
    - The plan, a work log in `.agents/work/`, and a review in `.agents/reviews/` exist and are staged.
    - When the task changed the phone layout, the work log records the check in Safari in the iOS Simulator.

## Fix

11. If a test fails, a check above fails, or the closing check's findings the user approved need fixing, start a fix session with this message:

    > Fix these problems in the staged change for `<plan path, or the task>`: <failures and findings, with their evidence>. Read the plan, work log, and review first, where they exist. Stage the fixes, and reply with one or two sentences on what changed and the files you changed.

12. Then start a new review session on the fix, unless the fix changed only a few lines. No fix gets a visual recheck: the user judges the closing check's fixes in the client. Check the facts again. After two rounds of fixes, stop and bring the user the remaining problems.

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
