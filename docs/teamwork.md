---
covers: >-
  How to have agents delegate to child sessions and start top-level sessions,
  how to run sessions in Git worktrees, and the skills bundled in skills/.
does_not_belong:
  - >-
    The concepts of sessions, context, and working copies, which
    docs/introduction.md explains.
  - >-
    Starting sessions and drafts, slash commands, and session menus in general,
    which docs/usage.md covers.
  - >-
    The reference for Ox's MCP tools, which docs/tools.md covers, and their
    full arguments, results, and refusals, which docs/dev/mcp-tools.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers, and what
    archiving or deleting leaves on disk, which docs/storage.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Work with child sessions and worktrees

Ask a session's agent to hand bounded tasks to child sessions, run independent
changes in Git worktrees, and mix harnesses and models on one problem. For how
sessions, context, and working copies relate, see
[Sessions, context, and working copies](introduction.md).

## Delegate to child sessions

Ask for child sessions in plain words:

> Split this change across child sessions: one to survey the existing
> middleware, one to implement the Redis token bucket. Once both report, start a
> fresh reviewer on GPT-6.2 Sol to check the diff.

Children can delegate in turn, up to Ox's
[child depth limit](configuration.md#fields) (two levels by default). Each child
appears beneath its parent in the sidebar, under the title the agent gave it. In
the parent's transcript, **To:** rows show the agent's messages to children,
including each child's opening task, and **From:** rows show reports. These rows
name each child by the short name its parent gave it.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/teamwork-desktop-dark.png"
  >
  <img
    src="images/teamwork-desktop-light.png"
    alt="The sidebar with a session's children and grandchildren expanded beneath it, beside the parent's transcript showing To and From rows with the children's names"
  >
</picture>

- **Families:** a parent with children shows a chevron after its title. Choose
  it (**Show Child Sessions** / **Hide Child Sessions**) to expand or collapse
  the family without opening the session. Families start expanded. If a child in
  a collapsed family is running, has an unread turn, or is waiting for your
  approval or answer, it and its parents stay visible in an expanded workspace.
  Other children stay hidden until you expand their families again.
- **Reports:** when a child replies to other sessions, Ox sends its parent the
  first 2,000 characters. A child can also send its parent an explicit update
  without ending its turn. Reports reach the parent after its current step, even
  during a long turn. If you stopped the parent, they wait until you
  [resume it](usage.md#steer-or-stop-a-turn). An interrupted child reports the
  interruption instead of a reply.
- **Messages:** a parent's correction steers a working child just like yours.
  See [`send_message`](tools.md#send_message) for how the parent checks delivery
  and which sessions it can message. A parent can stop a working child's turn
  with [`interrupt_session`](tools.md#interrupt_session), which does not pause
  the child.
- **Talking to a child:** select a child to read its transcript, answer its
  approvals, or send it a prompt. Its reply to you stays in the child. If the
  same turn also took input from another session, the parent gets a notice
  instead of the reply.
- **Settings:** a child takes its parent's harness, model, and effort unless the
  agent asks for others, and always its parent's permission mode. It runs in its
  parent's directory unless the agent names another existing directory or asks
  for a new worktree. In [Manual and Auto](permissions.md#permission-modes),
  starting a child outside the parent's directory and its subdirectories,
  including in a new worktree, requires your approval. A child can use an
  existing Ox worktree only if its parent or another ancestor owns it.
- **Cleanup:** the parent's agent can archive and unarchive its own children.
  Archiving a session archives its whole family.

[Ox tools](tools.md#delegating-work) names the tools agents use to start,
message, report to, and archive sessions.

### Review with another model

Any configured harness and model can review the work, from a fresh context in
the same directory:

> Start a fresh child session on Pi with GPT-6.2 Sol to review the uncommitted
> changes here. Have it report findings without editing files.

The reviewer reads the code itself, not the parent's reasoning about it. To let
a child edit independently instead, ask:

> Start a child in its own worktree from your current commit. Have it implement
> the parser and report the branch when it's ready.

The child gets its own branch and the corresponding subfolder of the parent's
checkout. It does not inherit the parent's uncommitted edits. Its report does
not merge its branch. If the source repository keeps its Git data in a session's
worktree, as an initialized submodule can, use a separate clone as the source.
That keeps the child's branch from being removed with the source checkout.

## Start a separate top-level session

For independent changes rather than help with the current task, ask a top-level
session's agent to start separate top-level sessions. They appear alongside the
original session, not beneath it. See
[`create_top_level_session`](tools.md#create_top_level_session) for working copy
choices and the limits on what the originating agent can do.

## Run a session in a worktree

In a workspace that is a Git repository with at least one commit, the
new-session draft shows a **Worktree** menu above the message box. It starts on
**New Worktree**.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/teamwork-worktree-desktop-dark.png"
  >
  <img
    src="images/teamwork-worktree-desktop-light.png"
    alt="A new-session draft in the atlas workspace with the Worktree menu open, offering New Worktree, checked, and Work Locally"
  >
</picture>

- **New Worktree** makes a Git worktree for the session in
  [Ox's worktree folder](storage.md#ox-files), on a new branch `ox/<session ID>`
  from the workspace's current commit. Uncommitted edits in the workspace stay
  behind.
- **Work Locally** runs the session in the workspace folder itself, sharing its
  files and branch with every other session there.

If your workspace is a subfolder of a repository, Ox checks out the repository
and starts in the corresponding subfolder. That folder must exist in the commit.
If it contains only untracked files, choose **Work Locally** instead. Children
share the worktree unless you ask for another directory or a new worktree.

### Finish or restore work in a worktree

Before archiving or deleting a session, copy out any files Git ignores.
**Ignored files disappear with the worktree without a warning**, including edits
to a copied `.env`.

Commit changes you want to keep on a branch. If `HEAD` is detached, create a
branch at that commit. Push any local submodule commits to their remotes.

Choose **Archive** from the session menu. Ox normally removes every worktree
owned by the session and its descendants but keeps their branches. A borrowed
ancestor checkout stays in place. If it finds uncommitted changes, unpushed
submodule commits, or a detached `HEAD`, it asks first. Choose **Archive** in
that dialog only if you are willing to discard unsaved work in all those
checkouts. **Delete…** refuses instead with **Can’t Delete Session**. Save the
work as above before trying again.

**Session Archived — Worktree Cleanup Incomplete** means the session is already
in **Archived**. Inspect the folder named in the warning. If work appeared while
the family was stopping, the checkout is still there: unarchive the session to
save it. If Git failed during removal, only part of the folder may remain.

Unarchiving restores each owned worktree from the branch it was on when
archived, before making any session in the family available. If you removed the
folder before archiving, Ox uses the branch Git still lists for that worktree,
even if you renamed it. If that branch is gone, Ox starts a new branch from the
source checkout's current commit (the parent's checkout for a child). If Ox
cannot restore the directory, the family stays archived. If a folder remains at
the session path but Git no longer recognizes it as the session's worktree, Ox
leaves it untouched. Stop any process still writing there, move the entire
folder (including hidden files) to a safe location outside the session path,
then unarchive to get a fresh checkout.
[Session cleanup](storage.md#session-cleanup) lists what each action leaves.

### Copy ignored files into worktrees

A new worktree holds only committed files. To give it ignored local files, such
as `.env`:

1. Create `.worktreeinclude` at the repository's root.
2. List the files in `.gitignore` patterns:

   ```gitignore
   .env
   config.local.json
   ```

Each new worktree, and each worktree made again from its branch, gets a copy of
every untracked file that matches `.worktreeinclude` and that Git ignores. The
copies are independent of the originals.

## Use the bundled skills

Install the development and audit skills from the Ox checkout, replacing any
installed copies:

```sh
make install-skills
```

They are copied to the [skills folder](storage.md#ox-files). To run one, type
**/** in the message box and choose it. They keep their plans, work logs,
reviews, and audits in the [records folder](storage.md#ox-files), which every
checkout shares.

| Skill               | Does                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ox-task`          | Carries one task through `/ox-plan`, `/ox-work`, and `/ox-review`, each in its own child session in the shared checkout, and commits the task. |
| `/ox-plan`          | Explores a change and writes a plan in `plans/`.                                                                                               |
| `/ox-work`          | Implements a plan, writes a work log in `work/`, and stages the changes.                                                                       |
| `/ox-review`        | Reviews a change, fixes every finding, writes a review in `reviews/`, and stages the fixes.                                                    |
| `/ox-audit-defects` | Audits Ox for structures that let classes of defects happen, and writes the audit in `audits/defects/`.                                        |
| `/ox-audit-docs`    | Audits Ox's documentation against `AGENTS.md`, fixes it, and writes a report in `audits/docs/`.                                                |

Run `/ox-task` in a clean checkout: it stops if there are already changes. It
starts each stage with the harness, model, and effort the checkout's `AGENTS.md`
assigns to that stage, and with those in its
[stage table](../skills/ox-task/SKILL.md#child-sessions) for a stage `AGENTS.md`
does not assign. Check the Pi models in the table against a new draft's
[model picker](usage.md#choose-a-model-and-effort). The built-in configuration
includes GPT-6.2 Sol but not GPT-6.2 Astra, which hard tasks and complex fixes
need. If your Pi account offers Astra,
[add it to Pi's models](configuration.md#harnesses) with the required effort.
