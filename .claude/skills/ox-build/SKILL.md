---
name: ox-build
description: Run the web client rewrite as its top orchestrator, starting one milestone orchestrator at a time from `docs/dev/web-ui/milestones/`, bringing each finished milestone to the user for sign-off, and pushing `web-ui` after each. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[milestone file to start from, if not the first unsigned one]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Ox is replacing its deleted SwiftUI app with a React web client, built on the `web-ui` branch from the milestone files in `docs/dev/web-ui/milestones/`. Carry the build through every milestone, one at a time, and bring each to the user for sign-off. Build nothing yourself.

## Rules

- The user directs every task of the build to run through `/ox-milestone`, `/ox-task`, `/ox-plan`, `/ox-work`, and `/ox-review`.
- One session works at a time. Start one milestone orchestrator, wait for its milestone report, and start no other.
- Start each milestone orchestrator with `create_session`, harness `claude`, model `claude-opus-5-5`, effort `high`, in this checkout, titled `Milestone: <number> <name>`. Never send a finished orchestrator more work; a new round of work is a new orchestrator.
- A milestone orchestrator's turn ends each time it waits on a stage session, with a line beginning `Waiting:`. Such a report needs nothing from you: end your turn without replying. Act on a report that is a milestone report or names a blocker.
- Ask the user with the AskUserQuestion tool.
- Every session shares the checkout's index. Commit a change of your own, such as a skill edit the user approved, with `git commit --only <files>`, never with a plain `git commit`.
- Only the user approves a merge, a push to `main`, or a pull request.

## Start

1. Check that the checkout is on `web-ui` and `git status --short` is empty. Otherwise tell the user and stop.
2. Choose the milestone: the file `$ARGUMENTS` names, or the lowest-numbered milestone file the user has not signed off in this session. When that is unclear, ask the user.

## Run a milestone

3. Start a milestone orchestrator with this message:

   > Run `/ox-milestone <milestone file>`. When the milestone is done, reply with `/ox-milestone`'s final response.

4. When its milestone report arrives, bring the user the report, and ask with the AskUserQuestion tool whether to sign off the milestone, after they have looked through its side-by-sides under `.state/compare/` and checked the client on a real iPhone.
5. If the user asks for changes, archive the orchestrator and start a new one with this message, then go to step 4:

   > Run `/ox-milestone <milestone file> -- fix: <the user's changes>`. When the fixes are done, reply with `/ox-milestone`'s final response.

6. When the user signs off, run `git push origin web-ui`, archive the orchestrator with `archive_session`, and start the next milestone from step 3.

## Finish

7. After the last milestone, ask the user whether to open the pull request from `web-ui` to `main`, and what happens to `.agents/`, `docs/dev/web-ui/milestones/`, `docs/dev/web-ui/reference/README.md`, and the build's skills in `.claude/skills/` before it opens. Do only what the user approves.

## Final response

When the user has signed off the last milestone, reply in the form below and nothing else.

```markdown
One or two sentences on what the build delivered.

**Milestones:** 1 Foundation `abc1234` · 2 Session sidebar `def5678` · …

**Open:** follow-up work the milestone reports named, or `None.`
```

Give each milestone the last commit pushed for it.
