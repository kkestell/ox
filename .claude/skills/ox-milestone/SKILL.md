---
name: ox-milestone
description: Carry one milestone of the web client rewrite from its file in `docs/dev/web-ui/milestones/`, splitting it into small tasks and running each with `/ox-task`, then report the milestone. Use as a milestone orchestrator started by `/ox-build`. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[milestone file] [-- fix: changes the user asked for]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Deliver everything the milestone file asks for, one small task at a time, and report the milestone. Build nothing yourself: every change goes through `/ox-task`.

## Rules

- Run one task at a time with `/ox-task`, which starts and archives the stage sessions. Start no other sessions.
- Whenever your turn ends while a stage session runs, end it with one line, `Waiting: <stage> for <task>`. When a task was committed since your last turn ended, put `/ox-task`'s final response before that line.
- Ask the user nothing directly. When a decision, a blocker, or a flaky test needs the user, end your turn with a line beginning `Decision:` that gives the question, its options, and your recommendation; the top orchestrator asks the user and sends you the answer. Raise only what the milestone file, `docs/dev/web-ui/reference/README.md`, `AGENTS.md`, and `docs/dev/architecture.md` do not settle.
- Never call `read_session`.
- After every three tasks committed in your run, hand off before starting the next: write `.agents/handoffs/<milestone file name>` with the task list (committed tasks with their commits; remaining tasks with their rules, scenes, and difficulty), open decisions, and anything a fresh orchestrator needs that the milestone file, the skills, and the commits do not hold. Commit it with `git commit --only` and reply with one line, `Handoff: <path>`.
- A task is small: one reviewable change, such as one rule group, one component, or one tool. Order tasks so each builds on committed work.
- Every session shares the checkout's index. A change that belongs to no task in flight, such as a decision for later milestones recorded in their files, lands at once as its own commit with `git commit --only <files>`, never with a plain `git commit`.

## Start

1. Read `<milestone> $ARGUMENTS </milestone>`, the milestone file it names, `docs/dev/web-ui/reference/README.md`, and the milestone files before it. If `$ARGUMENTS` carries `-- fix:`, the changes after it are the milestone's work instead of the whole file.
2. Check that `git status --short` is empty. Otherwise stop and report what is there.
3. If `.agents/handoffs/<milestone file name>` exists, take its task list and continue from it. Otherwise list the tasks. For Foundation, the sidebar, the transcript, and files, the first task's description asks its planner to research the options for that area's state and rendering and measure where it matters; the task records the approach in `docs/dev/architecture.md` and builds its first piece on it. Until the performance milestone, a task avoids work that is obviously wasted. Examples of what such an approach might settle, not decisions:
   - An update re-renders only the components that read what changed.
   - Finished Markdown is parsed and rendered once; streaming re-renders only the growing tail.
   - Bursts of streaming updates apply at most once per frame.
   - Long lists render only what is near the viewport.

## Run the tasks

4. For each task, run `/ox-task` with a description that names the milestone file, the rules the task delivers, the scenes that show them, anything in the `web-modules` tag worth reading for it, and its difficulty, which picks the model that does its work. Easy is a change that follows a pattern the client already has, Medium is new behavior with one clear design, and Hard is new state, concurrency, or a design the plan had to choose among options for. Rate a task by comparing it with these committed tasks: Easy like `18cc168d` (queued input, errors, and prompt images); Medium like `7c373cc6` (code highlighting) and `cece1fb6` (messages between sessions); Hard like `a3df7c8e` (transcript foundation) and `434d521d` (telling reader scrolls from client writes). An Easy piece of work joins a neighbouring task unless that task is Hard.
5. When `/ox-task` reports part of a task split off, add that part to the list. When it brings a blocker, bring it to the user.
6. Update the list as tasks teach you about the rest.

## Close the milestone

7. When every rule of the milestone file, or every fix, is committed, run `/ox-task` once more with a description asking only for the milestone's closing visual check. Bring its findings to the user in a `Decision:` line, each with a recommendation, and fix only what the user approves. The check judges only the scenes that show what this milestone and earlier ones build. A milestone with no such scenes skips this step.
8. Give the final response.

## Final response

When the milestone is done, reply in the form below and nothing else.

```markdown
**Milestone report:** One to three sentences on what the milestone delivered against its file.

**Commits:** `abc1234` Task title · `def5678` Task title

**Visual:** each scene and platform compared, with any difference left and why.

**Open:** follow-up work and anything the milestone files should change, or `None.`

**Check on the iPhone:** what the user should try on a real phone.
```
