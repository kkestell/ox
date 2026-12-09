---
name: ox-build
description: Run the web client rewrite as its top orchestrator, splitting each milestone from `docs/dev/web-ui/milestones/` into tasks and running each under a fresh task orchestrator, bringing each finished milestone to the user for sign-off, and pushing `web-ui` after each. Never use it unless the user invokes it or explicitly asks for it.
argument-hint: "[milestone file to start from, if not the first unsigned one]"
---

Use this skill only when the user invokes it or explicitly asks for it. Never use it on your own initiative.

## Objective

Ox is replacing its deleted SwiftUI app with a React web client, built on the `web-ui` branch from the milestone files in `docs/dev/web-ui/milestones/`. Carry the build through every milestone, one at a time, and bring each to the user for sign-off. Build nothing yourself.

## Rules

- The user directs every task of the build to run through `/ox-task`, `/ox-plan`, `/ox-work`, and `/ox-review`, and each milestone's closing check through `/ox-milestone`.
- You decide each milestone's tasks. A task orchestrator runs one task and stops; a milestone orchestrator runs the closing check and reports the milestone.
- One session works at a time. Start one orchestrator, wait for its final response, archive it, and only then start the next.
- Start each orchestrator with `create_session`, harness `claude`, model `claude-opus-5-5`, effort `high`, in this checkout, titled `Task: <milestone number>.<task number> <task>` or `Milestone: <number> <name>`. Never send a finished orchestrator more work.
- An orchestrator's turn ends each time it waits on a stage session, with a line beginning `Waiting:`. Such a report needs no reply unless it shows a process problem, as Watch the process describes. Act on a final response and on a report that begins with `Decision:`.
- Ask the user with the AskUserQuestion tool.
- Every session shares the checkout's index. Commit a change of your own, such as a skill edit the user approved, with `git commit --only <files>`, never with a plain `git commit`.
- Only the user approves a merge, a push to `main`, or a pull request.

## Watch the process

While a milestone runs, you own the workflow as well as the outcome. Read each report for signs that the process, not the code, is going wrong: a stage looping on fix rounds, a session struggling with a tool or an environment, sessions doing work nobody will use, a skill contradicting another skill, `AGENTS.md`, or the user's direction, or stages running out of order. When you see one, find the cause from the reports, the repository, and the files the stages wrote. Never call `read_session`.

- Correct an orchestrator that departs from its skill by message, quoting the step.
- Bring a change to a skill, a doc, or the tooling to the user with its cost and tradeoffs, and make it only once they approve. Commit it with `git commit --only`, and tell the running orchestrator to re-read the skill it changed.
- Research a blocker you cannot settle yourself, such as a tool that will not drive the Simulator, in a separate child session with a bounded assignment, and bring its finding to the user.
- Record each issue as it comes up in `.agents/retros/<milestone number>-<slug>.md`: what happened, what it cost in sessions or time, and the fix or proposal.
- Give each task a row in the retro's Numbers table with its rating and what it took: sessions, fix rounds, and redesigns. At the sweep, a task whose outcome does not match its rating is a calibration issue: propose the anchor tasks it changes.

When the milestone's last task starts, sweep the whole milestone: read the orchestrator's transcript and the stage transcripts behind each problem, and finish the retro with the issues fixed during the milestone, the open ones with a proposed fix each, the follow-ups the sessions reported, and the sessions each task took. Bring the open issues to the user and make the fixes they approve before the next milestone starts.

## Start

1. Check that the checkout is on `web-ui` and `git status --short` is empty. Otherwise tell the user and stop.
2. Choose the milestone: the file `$ARGUMENTS` names, or the lowest-numbered milestone file the user has not signed off in this session. When that is unclear, ask the user.

## Run a milestone

3. Write the milestone's task list in `.agents/milestones/<milestone file name>` and commit it with `git commit --only`. A task is small: one reviewable change, such as one rule group, one component, or one tool. Order tasks so each builds on committed work, and give each the milestone rules it delivers, the scenes that show them, anything in the `web-modules` tag worth reading for it, and its difficulty, which picks the model that does its work. Easy is a change that follows a pattern the client already has, Medium is new behavior with one clear design, and Hard is new state, concurrency, or a design the plan has to choose among options for. Rate a task by comparing it with these committed tasks: Easy like `18cc168d` (queued input, errors, and prompt images); Medium like `7c373cc6` (code highlighting) and `cece1fb6` (messages between sessions); Hard like `a3df7c8e` (transcript foundation) and `434d521d` (telling reader scrolls from client writes). An Easy piece of work joins a neighbouring task unless that task is Hard. For Foundation, the sidebar, the transcript, and files, the first task asks its planner to research the options for that area's state and rendering and measure where it matters; it records the approach in `docs/dev/architecture.md` and builds its first piece on it. Until the performance milestone, a task avoids work that is obviously wasted.
4. For the first task the list does not mark committed, start a task orchestrator with this message:

   > Run `/ox-task <the task's description, naming the milestone file, its rules, its scenes, what to read in web-modules, and its difficulty>`. Reply with `/ox-task`'s final response.

5. When it brings a `Decision:`, ask the user and send it the answer. When its final response reports the task committed, mark the task committed in the list with its commit, add any part it split off as a new task, revise the rest of the list if the task changed what it needs, commit the list, archive the orchestrator, and go to step 4.
6. When the list marks every task committed, start a milestone orchestrator with this message:

   > Run `/ox-milestone <milestone file>`. Reply with `/ox-milestone`'s final response.

7. When its milestone report arrives, bring the user the report with a link to the milestone's retro, and ask with the AskUserQuestion tool whether to sign off the milestone, after they have looked through its side-by-sides under `.state/compare/` and checked the client on a real iPhone.
8. If the user asks for changes, archive the milestone orchestrator, add the changes to the list as tasks, and go to step 4.
9. When the user signs off, run `git push origin web-ui`, archive the milestone orchestrator, and start the next milestone from step 3.

## Finish

10. After the last milestone, ask the user whether to open the pull request from `web-ui` to `main`, and what happens to `.agents/`, `docs/dev/web-ui/milestones/`, `docs/dev/web-ui/reference/README.md`, and the build's skills in `.claude/skills/` before it opens. Do only what the user approves.

## Final response

When the user has signed off the last milestone, reply in the form below and nothing else.

```markdown
One or two sentences on what the build delivered.

**Milestones:** 1 Foundation `abc1234` · 2 Session sidebar `def5678` · …

**Open:** follow-up work the milestone reports named, or `None.`
```

Give each milestone the last commit pushed for it.
