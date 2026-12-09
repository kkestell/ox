# Milestone 7 retro

Milestone orchestrator: `7ZXmSXQxtZV`, in its Ox worktree on branch
`ox/7ZXmSXQxtZV`.

## Issues

| # | Issue | Cost | Fix or proposal |
| - | ----- | ---- | --------------- |
| 1 | `/ox-milestone` still says to work on `main`, but Ox started the orchestrator in its own worktree, and `main` is checked out in `/Users/kyle/projects/ox`. Same as milestones 4 and 6. | None. | Tasks commit on `ox/7ZXmSXQxtZV`, which started at `main` (`4741c7c`), and land as milestone 6 did. Proposed again: `/ox-milestone` says "commit on the worktree's branch and land it on `main` through a pull request". |
| 2 | The milestone asks for measurements on a real iPhone, which no agent can operate, and no device is connected. | One user question before the first task. | The user dropped the real iPhone: Chromium first, Safari second, on the Mac. Recorded in the milestone file. |
| 3 | Task 1's Chromium calibration measured the browser's frame scheduler: headless Chromium paced rAF at 66.7 ms on an empty page, so every Chromium budget was invalid. Neither the plan nor the work session ran an empty-page control before calibrating; the review caught it. | One calibration run, one verification run, one user question, one complex fix session. | The user chose to measure Chromium's main-thread work with Long Animation Frames. Proposed: `/ox-plan` requires a no-op control for any timing method before a baseline is taken. |
| 4 | Each budget is 120% of the current client's median, so every scenario passed at calibration and the milestone's "tune until each is met" needed no tuning. The absolute numbers all sit under the RAIL and INP thresholds, so no tuning was warranted either. | None. | Proposed: a performance milestone names absolute targets up front, so a self-derived budget cannot pass by construction. |
| 5 | Task 1's second review replaced Chromium's LoAF metrics with main-thread CPU time while fixing its own finding, a design change made inside review. | None beyond the review. | Accepted: the fix measured what the user chose, the client's main-thread work. |
