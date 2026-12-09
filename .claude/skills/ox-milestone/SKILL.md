---
name: ox-milestone
description: Close one milestone of the web client rewrite once `/ox-build` has committed every task in its list, by running the milestone's closing visual check with `/ox-task`, fixing what the user approves, and reporting the milestone. Use as a milestone orchestrator started by `/ox-build`. Never use it unless the user invokes it or explicitly asks for it, or a skill or orchestrating session the user started runs it.
argument-hint: "[milestone file]"
---

Use this skill only when the user invokes it or explicitly asks for it, or when a skill or orchestrating session the user started runs it. Never use it on your own initiative.

## Objective

Close the milestone: check what it built against its references, fix what the user approves, and report it. Build nothing yourself: every change goes through `/ox-task`.

## Rules

- Run `/ox-task` for the closing check and its fixes; it starts and archives the stage sessions. Start no other sessions.
- Whenever your turn ends while a stage session runs, end it with one line, `Waiting: <stage> for <task>`.
- Ask the user nothing directly. Bring each decision in a line beginning `Decision:` that gives the question, its options, and your recommendation within its first 400 characters; the top orchestrator asks the user and sends you the answer.
- Never call `read_session`.

## Close the milestone

1. Read `<milestone> $ARGUMENTS </milestone>`, the milestone file it names, its task list in `.agents/milestones/`, and `docs/dev/web-ui/reference/README.md`. Check that `git status --short` is empty; otherwise stop and report what is there.
2. Run `/ox-task` with a description asking only for the milestone's closing visual check. The check judges only the scenes that show what this milestone and earlier ones build. A milestone with no such scenes skips this step.
3. Bring its findings to the user in a `Decision:` line, each with a recommendation, and fix only what the user approves.
4. Give the final response.

## Final response

When the milestone is closed, reply in the form below and nothing else.

```markdown
**Milestone report:** One to three sentences on what the milestone delivered against its file.

**Commits:** `abc1234` Task title · `def5678` Task title

**Visual:** each scene and platform compared, with any difference left and why.

**Open:** follow-up work and anything the milestone files should change, or `None.`

**Check on the iPhone:** what the user should try on a real phone.
```
