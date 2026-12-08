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

2. **A plan's answered question costs a whole new planning session.** Task 1's
   plan left one question (the text of empty Workspaces and Archived sections).
   `/ox-task` step 5 starts a new planning session for the answer, which here
   adds two strings and two assertions to a finished plan. Cost: one Opus xhigh
   planning session. Proposed: when the plan already lays out the chosen
   option, the answer goes into the plan's work assignment instead of a new
   planning session.

3. **The scene capture produced false findings twice.** In task 2 the capture
   left the pointer on a row it had clicked, so the row showed its hover fill.
   In task 3 Playwright's `animations: "disabled"` cancelled the scroll-driven
   animation that fades a cut title, so the fade went missing. Each was fixed
   in `scripts/webshot.mjs` inside its task. Cost: one fix round each (fix,
   review, and a second visual session). Proposed: nothing more; both fixes
   are general. If another capture artifact turns up, a visual session should
   check the live page before reporting a finding as a client defect.

4. **A work session's own visual doubts went unreconciled.** Task 4's work
   session reported two differences from the reference (the desktop menu at
   the window's corner, taller phone menu items). The visual session, told
   that position is not a finding, reported none, and the orchestrator
   committed without weighing the two. The corner position is the capture's
   synthetic right-click at (0, 0); the phone items are about 44 pt against
   the reference's 37 pt. Cost: none yet; carried to the closing check.
   Proposed: `/ox-task`'s visual message names any differences the work
   session reported, and the visual session rules on each.

## Product follow-ups the sessions reported

## Numbers

| Task | Commit | Sessions |
| ---- | ------ | -------- |
| 1 Sections and ordering | `b54bc37` | 5 (two plans) |
| 2 Families | `e74b49f` | 7 (one fix round: capture left the pointer on a clicked row) |
| 3 Titles and marks | `5fb970d` | 7 (one fix round: capture removed the title fade) |
| 4 Session menus | `e982728` | 5 (two plans, after three decisions) |
| 5 Menu dialogs | `d4e4a4e` | 4 (one decision, no replan: the plan already held the answer) |
| 6 Add Workspace | `36f0738` | 7 (one decision, no replan; one fix round: desktop icon) |
