---
name: ox-work
description: Implement a plan from Ox's records directory, write a work log there, and stage the changes for review. Use to carry out a written plan, not to plan or review. Never use it unless the user invokes it or explicitly asks for it, the checkout's `AGENTS.md` requires it, or a skill or orchestrating session the user started runs it.
argument-hint: "[plan path or slug]"
---

Use this skill only when the user invokes it or explicitly asks for it, when the checkout's `AGENTS.md` requires it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative. Where this skill and the checkout's `AGENTS.md` disagree, `AGENTS.md` governs.

## Objective

Implement the plan, record what was done, and stage the changes for review.

Plans, work logs, and reviews live in Ox's records directory, `${XDG_STATE_HOME:-$HOME/.local/state}/ox/agents/`, which every checkout shares. Paths such as `plans/` below are relative to it.

## Establish the work

1. Read `<plan> $ARGUMENTS </plan>` and select the plan in `plans/`:
   - If a path or slug is supplied, resolve it to a plan. Ask which plan to implement and stop only if it matches no plan or is ambiguous.
   - If no argument is supplied, inspect the plans for this checkout's code and repository evidence such as existing code, reviews, and Git history to identify unimplemented plans. If exactly one remains, select it and proceed without asking. Do not require an explicit completion marker to recognize an implemented plan. Ask which plan to implement and stop only if no unimplemented plan can be identified or multiple candidates remain.
2. Read the plan.

## Implement

3. Read the code the plan references before changing it. Carry out the plan's tasks in order and write the tests it names.
4. Build the ownership, boundaries, and types the plan's Design specifies. Where the plan leaves a shape open, follow the code rules in the checkout's `AGENTS.md` and these: one owner for each fact and rule, input checked once at the boundary, and types that admit only valid states.
5. Keep names consistent across the plan, code, and documentation. Keep the work within the user's authorized scope.
6. Revise the design when implementation exposes a weakness in the plan or a simpler complete solution. Preserve the user's requirements, record material departures in the work log, and report them under Surprises. A revision may remove what the plan lists under Additions but never adds a type, exported function or method, change to an exported interface, wire or prompt format, or harness hook the plan does not list, and never adds state or a branch for a case the plan does not handle. When the work seems to need one, stop building and report the need and the requirement it would serve.
7. Decide every question the work raises yourself, including how rare cases behave, such as races, crashes, failures that coincide, and states everyday use does not reach; handle those the simplest reasonable way. Ask the user with the AskUserQuestion tool only when the request and the plan leave open what the user sees in everyday use, and build what they choose.
8. Validate the change with every check the checkout's `AGENTS.md` requires, under its rules for tests and for working with the user. Fix failures before continuing. Record each check, its result, and any verification left to the user in the work log.

## Write the work log

9. Read this skill's `assets/_template.md` and use it to write the work log in `work/`, creating the directory if it does not exist. Name the file `YYYY-MM-DD-NNN-slug.md`, using today's date, the next sequence for the day, and the plan's slug.
10. Keep the log concise. Record where the work departed from the plan and why, decisions made during the work, the checks that ran, manual verification with the commands to reproduce it, and follow-up work. Do not repeat the plan, the diff, or the conversation.

## Stage

11. Stage the implementation. Do not stage unrelated changes. Do not commit.
12. Give the final response and stop.

## Final response

When the work is staged, reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the checks that passed and the steps you took.

```markdown
One or two sentences saying what was built and whether the plan's goal is met.

**Surprises:**

- A departure from the plan or follow-up work, in plain terms.

**Work log:** `~/.local/state/ox/agents/work/YYYY-MM-DD-NNN-slug.md` · **Lines:** code +80 / −40 (net +40) · tests +40 / −5 (net +35)

**Files:**

- `src/parser.rs` (modified)
- `src/tokens.rs` (created)

**Next:** `/ox-review staged changes for ~/.local/state/ox/agents/plans/YYYY-MM-DD-NNN-slug.md`
```

Write `None.` under Surprises if the work went as planned. Give the work log's and the plan's absolute paths. Count lines from the staged changes with `git diff --cached --numstat`. Count lines in test files and in inline test modules as tests, and the rest as code. List every staged file, marked `(created)` or `(modified)`.
