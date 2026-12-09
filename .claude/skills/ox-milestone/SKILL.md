---
name: ox-milestone
description: Carry the next task of one milestone of the web client rewrite from its file in `docs/dev/web-ui/milestones/`, keeping the milestone's task list and running the task with `/ox-task`, or close and report the milestone when no task is left. Use as a milestone orchestrator started by `/ox-build`. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[milestone file] [-- fix: changes the user asked for]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Deliver what the milestone file asks for one small task at a time, each task run by a fresh orchestrator: you run exactly one task, or the closing check, and stop. The milestone's task list in `.agents/milestones/<milestone file name>` carries the milestone from one orchestrator to the next. Build nothing yourself: every change goes through `/ox-task`.

## Rules

- Run one task with `/ox-task`, which starts and archives the stage sessions. Start no other sessions, and no second task.
- Whenever your turn ends while a stage session runs, end it with one line, `Waiting: <stage> for <task>`.
- Ask the user nothing directly. When a decision, a blocker, or a flaky test needs the user, end your turn with a line beginning `Decision:` that gives the question, its options, and your recommendation; the top orchestrator asks the user and sends you the answer. Raise only what the milestone file, `docs/dev/web-ui/reference/README.md`, `AGENTS.md`, and `docs/dev/architecture.md` do not settle.
- Never call `read_session`.
- A task is small: one reviewable change, such as one rule group, one component, or one tool. Order tasks so each builds on committed work.
- Every session shares the checkout's index. A change that belongs to no task in flight, such as a decision for later milestones recorded in their files, lands at once as its own commit with `git commit --only <files>`, never with a plain `git commit`.

## Start

1. Read `<milestone> $ARGUMENTS </milestone>`, the milestone file it names, `docs/dev/web-ui/reference/README.md`, and the milestone files before it. If `$ARGUMENTS` carries `-- fix:`, the changes after it are the milestone's work instead of the whole file.
2. Check that `git status --short` is empty. Otherwise stop and report what is there.
3. Read the task list, or write it if it does not exist: each task with the rules it delivers, the scenes that show them, and its difficulty. With `-- fix:`, add the fixes to the list as new tasks and commit the list with `git commit --only`. For Foundation, the sidebar, the transcript, and files, the first task's description asks its planner to research the options for that area's state and rendering and measure where it matters; the task records the approach in `docs/dev/architecture.md` and builds its first piece on it. Until the performance milestone, a task avoids work that is obviously wasted. Examples of what such an approach might settle, not decisions:
   - An update re-renders only the components that read what changed.
   - Finished Markdown is parsed and rendered once; streaming re-renders only the growing tail.
   - Bursts of streaming updates apply at most once per frame.
   - Long lists render only what is near the viewport.

## Run the tasks

4. Take the first task the list does not mark committed, and run `/ox-task` with a description that names the milestone file, the rules the task delivers, the scenes that show them, anything in the `web-modules` tag worth reading for it, and its difficulty, which picks the model that does its work. Easy is a change that follows a pattern the client already has, Medium is new behavior with one clear design, and Hard is new state, concurrency, or a design the plan had to choose among options for.
5. When `/ox-task` reports part of a task split off, add that part to the list. When it brings a blocker, bring it to the user.
6. When the task is committed, mark it committed in the list with its commit, revise the rest of the list as the task taught you, and commit the list with `git commit --only`. Give the final response.

## Close the milestone

7. When the list marks every task committed, run `/ox-task` once more with a description asking only for the milestone's closing visual check. Bring its findings to the user in a `Decision:` line, each with a recommendation, and fix only what the user approves. The check judges only the scenes that show what this milestone and earlier ones build. A milestone with no such scenes skips this step.
8. Give the final response.

## Final response

When a task is committed, reply with `/ox-task`'s final response, then one line, `**Next:** <the next task in the list, or the closing check>`, and nothing else.

When the milestone is done, reply in the form below and nothing else.

```markdown
**Milestone report:** One to three sentences on what the milestone delivered against its file.

**Commits:** `abc1234` Task title · `def5678` Task title

**Visual:** each scene and platform compared, with any difference left and why.

**Open:** follow-up work and anything the milestone files should change, or `None.`

**Check on the iPhone:** what the user should try on a real phone.
```
