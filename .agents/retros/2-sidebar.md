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

5. **Five of the six milestone 1 scenes still can't be judged.** The user's
   direction for the closing check took `files`, `parity-files`,
   `file-preview`, `parity-file-preview`, and `parity-file-error` to reach
   their state through sidebar rows. They also click file-tree rows, which
   milestone 5 builds, so all nine of their captures timed out and
   `make compare` exited 2. Retro 1's Open 8 made the same assumption. Cost:
   one decision; the captures ran in the same visual session. Proposed: the
   scenes move to milestone 5's closing check, recorded in its file.

6. **The preview relay stops at the background-command time limit.** The
   first relay ran at the 30-minute default and stopped mid-task. Restarted at
   the 2-hour maximum, and restarted again with every rebuild, it stays up as
   long as a task commits every two hours. Cost: one gap in the preview.
   Proposed: nothing; it holds while tasks keep committing.

## Product follow-ups the sessions reported

- iPhone notifications need HTTPS on the tailnet, a manifest, a service worker,
  and Web Push sent by `oxd` (task 7). Today notifications post only at
  `localhost` or `127.0.0.1`.
- A notification posts only while the page is hidden, as the milestone file
  says. Ox.app also notified while its window was visible but another app had
  focus; that is a one-line change in `notices.ts` (task 7).
- The desktop notification path was tested only against a stubbed
  notification API. Allowing the permission prompt and seeing a real
  notification needs a person (task 7).
- Mark icons are 17 px in both layouts; the phone reference uses 19 px, and no
  token holds that size (task 3).
- The age mark's once-a-minute tick re-renders every row: 2.8 ms at 1,000 rows
  on a CPU slowed to a quarter, against 1.6 ms for updating the labels alone
  (task 1). Left for the performance milestone.

## Numbers

| Task | Commit | Sessions |
| ---- | ------ | -------- |
| 1 Sections and ordering | `b54bc37` | 5 (two plans) |
| 2 Families | `e74b49f` | 7 (one fix round: capture left the pointer on a clicked row) |
| 3 Titles and marks | `5fb970d` | 7 (one fix round: capture removed the title fade) |
| 4 Session menus | `e982728` | 5 (two plans, after three decisions) |
| 5 Menu dialogs | `d4e4a4e` | 4 (one decision, no replan: the plan already held the answer) |
| 6 Add Workspace | `36f0738` | 7 (one decision, no replan; one fix round: desktop icon) |
| 7 Unread and notifications | `255ba79` | 3 (three decisions, no replan; no visual: nothing renders) |
