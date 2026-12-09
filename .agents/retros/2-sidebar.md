# Web UI build, milestone 2: workflow and tooling issues

Final. The user stopped the milestone during the closing recheck; the
closing-check fixes are staged and uncommitted. Sources: the Claude Code
transcripts in `~/.claude/projects/` and the Pi session files in `~/.pi/`, for
sessions started after 14:00 on 2026-12-08.

## Token spend

| Where | Sessions | Input and cache reads | Output | Screenshots read |
| ----- | -------- | --------------------- | ------ | ---------------- |
| Claude, two orchestrators (Opus) | 2 | 64.8M | 217K | 4 |
| Claude, stage sessions (17 Opus, 1 Sonnet) | 18 | 140.9M | 1.42M | 154 |
| Pi, visual sessions (Sol) | 11 | 13.1M | 41K | 836 |
| Pi, review and work sessions | 16 | 12.4M | 93K | 66 |

Where it went, largest first:

1. **Two Opus orchestrators re-read their whole context on every call.** The
   milestone orchestrator made 253 calls as its context grew from 42K to 231K
   tokens: 44 session starts, 43 archives, 50 shell commands, and 10 full
   transcript reads (122K characters). The top orchestrator made 233 calls,
   most of them to relay a `Waiting:` line. Neither did work that needed Opus.
2. **Every stage that wrote code planned on Opus at xhigh effort, and two
   tasks planned twice.** Medium work and complex fixes ran on Opus too. Each
   Opus stage session read 1.2M to 20M tokens.
3. **Visual checks read every screenshot `make compare` writes.** For each
   scene, platform, and scheme it writes a side-by-side, an overlay, and three
   or four magnified tiles: 26 files for one desktop-and-phone scene. A
   four-scene check read 88 images, and every later call in the session
   re-read them. The 11 visual sessions read 836 images; work and fix
   sessions read 154 more of their own captures. One or two images per scene
   would have shown every finding this milestone made.
4. **Duplicated stages.** Each task ran a visual session after the work
   session had already captured and compared the same scenes. Each visual
   finding cost a fix, a review, and a second visual session; two of the four
   such rounds fixed the capture script, not the client.

## Cuts

The user approved 2, 3, 5, and the items below them, and kept the two-level
orchestration. The skills carry them in the commit after this retro:
orchestrators never call `read_session`; only the closing check runs a visual
session, and its fixes get no recheck; planning, Medium work, and complex fixes
run on Pi; a fix of a few lines gets no review; no session but the top
orchestrator asks the user; and a finished session is archived in the turn that
starts the next.

Proposed:

1. **One orchestrator.** The top orchestrator runs `/ox-milestone` and
   `/ox-task` itself, with no milestone orchestrator between it and the stage
   sessions. It acts on each report's first 400 characters and on
   `git status`, opens only the file holding a fact it needs, and never calls
   `read_session`. It archives a finished session in the same turn it starts
   the next.
2. **One image per scene and platform.** `make compare` writes only the
   side-by-side, in light scheme; dark only when a task changes colors. No
   overlay and no tiles by default; a session that needs a closer look crops
   the one region it is judging.
3. **No separate visual session per task.** The work session's capture is the
   task's visual check; the milestone keeps one closing check.
4. **Planning and Medium work off Opus.** Planning on Pi Astra at high effort,
   Medium work on Pi Sol. Claude keeps only simple fixes on Sonnet.
5. **Smaller fix loop.** A fix of a few lines gets no review session; its
   recheck covers only the scenes it touches.

## Fixed during the milestone

| # | Issue | Cost | Fix |
| - | ----- | ---- | --- |
| 2 | A plan's answered question cost a whole new planning session. | Two Opus xhigh planning sessions (tasks 1 and 4). | `/ox-task` plans each task once; the answer goes into the work session's message (`6a8d3f9`). |
| — | `read_session` returned pages of up to 40,000 characters. | 122K characters across 10 reads by the milestone orchestrator alone. | Pages of 8,000 characters, in ox#541 against `main`. |

## Open

1. **The skills route the user's decisions around the top orchestrator.**
   `/ox-task` tells every Claude stage session to ask the user directly with
   AskUserQuestion, and `/ox-milestone` tells the milestone orchestrator to do
   the same. The user's direction for this milestone is that they talk only to
   the top orchestrator. Handled by message at the start: every question comes
   up the chain, except the closing visual check's findings, which the milestone
   orchestrator asks the user directly, as the user asked. Proposed: to bring to
   the user.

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
