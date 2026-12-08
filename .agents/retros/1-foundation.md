# Web UI build, milestone 1: workflow and tooling issues

Final. Sources: the milestone
orchestrator's transcript and the stage sessions' transcripts.

## Fixed during the milestone

| # | Issue | Cost | Fix |
| - | ----- | ---- | --- |
| 1 | I overruled the user's own direct request to a child (a Sol review) because `/ox-task` fixed every stage to Opus. Nothing tells a parent session that the user spoke to its child directly. | One extra AskUserQuestion to the user. | `/ox-task` reviews now run in Sol (`bb8f2df`). The underlying gap is still open: see Open 1. |
| 2 | The visual check found mismatches one per pass (dark phone background, then dark desktop header, then divider shade), all present from the first capture. Each finding cost Fix, review, and visual sessions. | Task 3: 10 sessions, 6 in the loop. Two Sol reviews of one-line token edits found nothing. | One pass reports everything, shade differences go to the closing check, token-only fixes skip review, one visual fix round (`9d5d1db`). |
| 3 | The orchestrator ran review and visual in parallel after a fix, against step 9's order. | A stale capture was possible; it wasn't stale in the end. | Corrected by message, then written into step 9 (`9d5d1db`). |
| 4 | The iOS Simulator check had no documented method. The Simulator is headless, and WebDriver taps never reach the page. The Fix session spent its turn on osascript, safaridriver, and Accessibility. | Task 4: one Fix session, mostly wasted, plus a research session. | AXe taps, documented in `docs/dev/documentation.md` (`05c9f3c`). Task 5 checked every state with real taps. |
| 5 | A doc-only task went through `/ox-plan` and `/ox-review`, which both exclude doc-only edits. | One planning session; the redirect arrived after Work had started. | `/ox-task` has a one-session documentation path (`a4b0d03`). |
| 6 | The milestone file asked for menu, dialog, and disclosure components that no milestone 1 feature uses, and the test rules require a reachable use. | One decision for the user. | Each component is built with its first real use, recorded in the milestone files (`9bcf9b7`). |
| 7 | The closing visual check was asked to read every scene's side-by-sides (52 scenes, about 200 images), though about 9 show anything milestone 1 builds. `/ox-milestone` step 7 said "all its scenes". | Most of one long visual session. | Narrowed mid-run; step 7 now judges only scenes showing what has been built (`56f7903`). |

## Open

1. **Skipped by the user.** The user talks only to the top orchestrator, which passes messages down. **A user's direct instruction to a stage session isn't visible above it.**
   When the user tells a child something that conflicts with its skill, the
   parent finds out only from the child's report, and the parent's rules still
   say otherwise. Proposed: one line in `/ox-build`, `/ox-milestone`, and
   `/ox-task`: before correcting a child's departure from the skill, read its
   transcript for a user instruction. A user instruction stands.

2. **Done in `faf6c3c`.** **`/ox-work` never runs the screenshot and Simulator checks AGENTS.md
   requires.** The skill doesn't mention them. Tasks 3 and 4 both shipped work
   without the Simulator check, so each needed a Fix session. Task 5's work
   session ran it only because the orchestrator's message asked for it.
   Proposed: `/ox-work`'s last step drives a change to the web client at desktop
   and phone widths, and runs a change to the phone layout in Safari in the
   Simulator with AXe, following `docs/dev/documentation.md`.

3. **Done in `faf6c3c`.** **`/ox-review` step 6 can wipe the shared `node_modules`.** The navigation
   review symlinked the checkout's `cmd/ox/web/node_modules` into a detached
   worktree of the base revision. `make` there replaced its dependencies through
   the symlink and emptied the shared directory, which the review then restored
   by copying. Any session running tests at that moment would have failed for
   no reason. That review took 26 minutes, against 3 to 6 for the others.
   Proposed: step 6 installs dependencies in the detached worktree with
   `npm ci`, never through a link to the checkout's.

4. **No pause.** When the user paused for an Ox restart, the orchestrator could
   stop starting sessions but not the planning session already running, which
   finished its plan during the pause. It caused no harm this time. Proposed:
   nothing unless it bites; an interruption already stops a session.

5. **Done in `faf6c3c`.** **Commits in a shared checkout.** Every session shares one index. My skill
   commits went in mid-task with `git commit --only <file>`; a plain
   `git commit` would have swept a task's staged work into it. And the
   orchestrator put the milestone-file decision into the connection-states
   commit, mixing two changes. Proposed: `/ox-task` commits only during its own
   Commit step. Anything else, decisions included, lands as its own commit with
   `git commit --only`.

6. **Some states have no scene.** The connection states (reconnecting, the
   reload offer, Can't Connect) appear in no scene, so the visual check can't
   compare them with a reference. They were judged only from Simulator
   screenshots. Proposed: decide whether those states get references; if not,
   say in the milestone file that they're judged without one.

7. **Stage sessions report "Waiting:" lines.** Each stage change wakes the top
   orchestrator, which `/ox-build` tells to stay silent, but the harness
   requires a visible reply. That's harmless, but every status line costs a
   turn. Proposed: nothing; the noise is small.

8. **Milestone 1's inspector, phone Files and file levels, and "Can't Load
   Session" were never compared with a reference.** The scenes that show them
   reach them by clicking sidebar or file rows, which milestone 2 and the files
   milestone build, so six of the nine closing scenes stopped before capturing.
   Proposed: the milestone that builds those rows rechecks these scenes; no
   change to the scenes.

## Product follow-ups the sessions reported

- Safari keeps its status bar and toolbar in the old color after the system
  appearance changes, until a reload (task 3).
- The Unplug icon's overlapping strokes look darker because the empty-state icon
  color is translucent (task 5).

## Numbers

| Task | Commit | Sessions |
| ---- | ------ | -------- |
| 1 Tools, store, shell | `eaaa188` | 4 |
| 2 Tokens and lint | `21a9a22` | 4 |
| 3 Layout shell | `e526b0b` | 10 |
| 4 Navigation | `a8062b3` | 7 |
| 5 Connection states | `9bcf9b7` | 4 |
| 6 Architecture doc | `beb9efd` | 2 |
| Closing visual check | `302fe14` | 3 (one stopped and replaced) |

Plus one Sol research session (AXe).
