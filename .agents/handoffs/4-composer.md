# Milestone 4 handoff

The build lives on branch `milestone-4`. Start by running
`git merge --ff-only milestone-4` in your worktree; your commits go on your
worktree's branch, and sign-off pushes it with `git push origin HEAD:main` after
rebasing onto `origin/main`.

## Committed

| Task                            | Commit     |
| ------------------------------- | ---------- |
| 1 Composer for a selected session | `35f6ed51` |

`46d86697` sizes tasks to one session in `/ox-milestone`. The retro is
`.agents/retros/4-composer.md`; keep adding to it.

## Remaining

Three tasks, run in parallel as the user directed: plan all three at once, then
work all three at once, in your one checkout. Name each plan's path in its
planning message so the planners don't collide, and tell each stage that the
others edit the same checkout and that it stages only its own files. Review each
task, run `make test-web` once all three are staged, and commit them together if
their files overlap.

| Task                         | Rules                                                                                                  | Scenes                                                                                     | Difficulty |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------- |
| Composer controls            | Settings menu, Command menu, Status line; Escape closes the command menu before it stops the session. | `parity-settings-menu`, `parity-pending`, `skills`, `parity-skills`, `parity-usage`, `parity-usage-reset` | Medium     |
| Approvals                    | Approvals.                                                                                             | `approval`, `question`, `parity-question`                                                  | Medium     |
| New session and attachments  | New session, and the Composer rule on pasting images, with attachments in the composer.                | `new-session`, `parity-new-session`, `parity-attachments`                                  | Hard       |

After the three land: the draft's Model picker grouped by harness (Settings
menu rule, needs both the controls and new-session tasks), then the closing
visual check and sign-off.

Planning messages and `web-modules` files worth reading per task: controls
`newSession.ts`, `skills.ts`, `usageWindow.ts`, `chat.ts`; approvals
`approval.ts`, `toolInput.ts`; new session `drafts.ts`, `newSession.ts`,
`attachment.ts`, `chat.ts`.

## User's directions

- Every stage runs on GPT through Pi: Sol `high` for Easy and Medium plans and
  work, review, visual, and simple fixes; Astra `high` for Hard plans and work
  and complex fixes. No Claude sessions.
- No flaky tests: a flake is root-caused and fixed, never rerun to green.
- Traces, logs, and captures go under the checkout's `.state/`.
- Finish fast: the user wants the milestone done within the hour, nothing
  dropped, no corners cut.
