# Web UI build, milestone 2: workflow and tooling issues

In progress. Sources: the milestone orchestrator's transcript and the stage
sessions' transcripts.

## Fixed during the milestone

| # | Issue | Cost | Fix |
| - | ----- | ---- | --- |

## Open

1. **The skills route the user's decisions around the top orchestrator.**
   `/ox-task` tells every Claude stage session to ask the user directly with
   AskUserQuestion, and `/ox-milestone` tells the milestone orchestrator to do
   the same. The user's direction for this milestone is that they talk only to
   the top orchestrator. Handled by message at the start: every question comes
   up the chain, except the closing visual check's findings, which the milestone
   orchestrator asks the user directly, as the user asked. Proposed: to bring to
   the user.

## Product follow-ups the sessions reported

## Numbers

| Task | Commit | Sessions |
| ---- | ------ | -------- |
