---
name: ox-work
description: Implement a plan from `.agents/plans/`, write a work log in `.agents/work/`, and stage the changes for review. Use to carry out a written plan, not to plan or review. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[plan path or slug]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Implement the plan, record what was done, and stage the changes for review.

## Establish the work

1. Read `<plan> $ARGUMENTS </plan>` and select the plan in `.agents/plans/`:
   - If a path or slug is supplied, resolve it to a plan. Ask which plan to implement and stop only if it matches no plan or is ambiguous.
   - If no argument is supplied, inspect the plans and repository evidence such as existing code, reviews, and Git history to identify unimplemented plans. If exactly one remains, select it and proceed without asking. Do not require an explicit completion marker to recognize an implemented plan. Ask which plan to implement and stop only if no unimplemented plan can be identified or multiple candidates remain.
2. Read the plan.

## Implement

3. Read the code the plan references before changing it. Carry out the plan's tasks in order and write the tests it names.
4. Keep names consistent across the plan, code, and documentation. Keep the work within the user's authorized scope.
5. Revise the design when implementation exposes a weakness in the plan or a simpler complete solution. Preserve the user's requirements and accepted decisions, record material departures in the work log, and report them under Surprises.
6. Decide every question the work raises yourself, including how rare cases behave, such as races, crashes, failures that coincide, and states everyday use does not reach; handle those the simplest reasonable way. When the change needs a product decision beyond the requirements and accepted decisions, ask the user with the AskUserQuestion tool, as the user experiences the product, without code names, and build what they choose.
7. Validate the change. Fix failures before continuing. When the change alters the web client, drive it at desktop and phone widths and inspect one representative screenshot of each. When it alters the phone layout, also drive it in Safari in the iOS Simulator, tapping through AXe as `docs/dev/documentation.md` describes, and inspect one representative capture. Capture more only to resolve a specific problem. Leave scene parity comparisons to the milestone's closing Visual stage; do not run `make compare` in Work. Record each check and its result in the work log.

## Write the work log

8. Read `.agents/work/_template.md`, or this skill's `assets/_template.md` if the workspace has none, and use it to write the work log in `.agents/work/`. Name the file `YYYY-MM-DD-NNN-slug.md`, using today's date, the next sequence for the day, and the plan's slug.
9. Keep the log concise. Record where the work departed from the plan and why, decisions made during the work, the checks that ran, manual verification with the commands to reproduce it, and follow-up work. Do not repeat the plan, the diff, or the conversation.

## Stage

When the user answers a product question that later tasks of the web client rewrite need, also add the answer under "Decisions made during the build" in its milestone file in `docs/dev/web-ui/milestones/`, and stage that file.
10. Stage the implementation, the work log, and the plan if it is not already staged. Do not stage unrelated changes. Do not commit.
11. Give the final response and stop.

## Final response

When the work is staged, reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the checks that passed and the steps you took.

```markdown
One or two sentences saying what was built and whether the plan's goal is met.

**Surprises:**

- A departure from the plan or follow-up work, in plain terms.

**Work log:** `.agents/work/YYYY-MM-DD-NNN-slug.md` · **Lines:** code +80 / −40 (net +40) · tests +40 / −5 (net +35)

**Files:**

- `src/parser.rs` (modified)
- `src/tokens.rs` (created)
- `.agents/plans/YYYY-MM-DD-NNN-slug.md` (created)
- `.agents/work/YYYY-MM-DD-NNN-slug.md` (created)

**Next:** `/ox-review staged changes for .agents/plans/YYYY-MM-DD-NNN-slug.md`
```

Write `None.` under Surprises if the work went as planned. Count lines from the staged changes, excluding `.agents/`, with `git diff --cached --numstat -- . ':(exclude).agents'`. Count lines in test files and in inline test modules as tests, and the rest as code. List every staged file, marked `(created)` or `(modified)`.
