# Work with a team and worktrees

Ask an agent to delegate tasks to child sessions, run independent edits in Git
worktrees, and combine different harnesses or models on the same problem. For
how conversations, context, and directories relate, see
[Sessions, context, and worktrees](introduction.md).

## Delegate work to child sessions

Ask your session's agent to start one or more child sessions for bounded tasks:

> Split this change into three child sessions: one to survey the existing
> middleware, one to implement the Redis token bucket, and a fresh reviewer on
> GPT-6.2 Sol to check the diff once both report back.

Children appear nested beneath their parent in the sidebar, up to
`max_child_depth` levels deep (default `2` in
[`config.json`](configuration.md)). Each child has its own transcript that you
can open and message directly.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/teamwork-dark.png"
  >
  <img
    alt="An expanded two-level child session tree in the sidebar beside a parent transcript showing CreateSession calls and incoming child reports"
    src="images/teamwork-light.png"
  >
</picture>

- Click or tap a session's chevron in the sidebar to expand or collapse its
  family without selecting it.
- Families start collapsed by default, but any child waiting for your approval
  or answer stays visible beneath its parent until resolved.
- When a child finishes a turn, Ox delivers a report automatically to its parent
  (waking a parked parent once it is idle). Incoming child messages appear as
  expandable envelope rows in the parent's transcript.
- Children inherit their parent's workspace, directory, and permission mode.
  Unless you ask for another harness, model, or effort, they inherit those too.

### Cross-model and cross-harness reviews

A child session can use any configured harness or model—for example, a Claude
Code parent can delegate a diff review to a Pi child running GPT-6.2 Sol or an
Ur child running DeepSeek V4.1 Flash:

> Start a fresh child session on Pi using GPT-6.2 Sol to review the uncommitted
> changes here. Have it report findings without editing files.

Because the child starts with fresh context in the same directory, it evaluates
the actual code rather than the parent's reasoning.

## Isolate edits in Git worktrees

When you start a new session in a Git workspace, Ox defaults to **New Worktree**
above the message box.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/new-session-dark.png"
  >
  <img
    alt="New Session draft view with the New Worktree option selected for the atlas workspace"
    src="images/new-session-light.png"
  >
</picture>

- **New Worktree** creates a linked Git worktree under
  `~/.local/share/ox/worktrees/<session-id>` on branch `ox/<session-id>` at the
  workspace's current `HEAD`, with Git hooks disabled. Uncommitted edits in the
  main checkout are not copied.
- **Work Locally** runs directly in the workspace folder, sharing working files
  and the checked-out branch with any other local session.
- Child sessions inherit their parent's working directory, so a whole family
  started in a worktree collaborates inside that worktree without disturbing
  your main checkout.

When you are done with a worktree session, have the agent commit and push or
merge its branch, then choose **Archive** in the session's context menu. Ox
removes the worktree directory while keeping the Git branch. If the worktree has
uncommitted changes, unpushed submodule commits, or a detached `HEAD`, Ox warns
you and asks before discarding work. See
[session cleanup](storage.md#session-cleanup).

### Copy ignored files with `.worktreeinclude`

If a worktree needs gitignored local files (such as `.env` or local config):

1. Create `.worktreeinclude` at the repository root.
2. List paths using `.gitignore`-style patterns:

   ```gitignore
   .env
   config.local.json
   ```

3. Verify Git also ignores those files—Ox only copies untracked, gitignored
   regular files matching `.worktreeinclude`.
4. Start a new worktree session (or unarchive one). Ox copies the matching files
   into the worktree automatically.

Copies are independent; editing the file in a worktree does not change the copy
in your main checkout.

## Start an independent top-level session from an agent

A top-level session can propose starting a separate top-level session (with its
own worktree by default) via `create_top_level_session`—for example, to hand off
unrelated follow-up work. In **Manual** and **Auto** modes, Ox asks for your
approval before creating it. Unlike a child, an independent top-level session
does not send reports back to the caller.

## Bundled skills

Ox includes five orchestration skills in `skills/` for Claude Code sessions.
After
[linking them into `~/.config/ox/skills/`](installation.md#install-bundled-skills-optional),
type `/` in the composer to invoke them:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/skills-dark.png">
  <img
    alt="The /skill completion menu showing /ox:review, /ox:pipeline, /ox:research, /ox:sweep, and /ox:handoff"
    src="images/skills-light.png"
  >
</picture>

| Skill          | Arguments                          | What it does                                                                                                                       |
| -------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `/ox:review`   | `[diff, branch, commit, or files]` | Reviews a change (default: uncommitted changes) with a child on another model/harness and runs up to two repair-and-verify rounds. |
| `/ox:pipeline` | `<the change>`                     | Runs plan, implement, and review across three fresh child sessions, then integrates into one unpushed commit.                      |
| `/ox:research` | `<question>`                       | Splits a question into 2–5 non-overlapping sub-questions for read-only child sessions and synthesizes verified findings.           |
| `/ox:sweep`    | `<scope and question>`             | Fans out 2–6 read-only surveyors, deduplicates confirmed findings, asks you which to fix, and assigns disjoint fixers.             |
| `/ox:handoff`  | `[focus]`                          | Writes current session state to `handoff.md` and continues in a fresh session.                                                     |
