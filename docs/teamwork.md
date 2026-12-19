---
covers: >-
  How to have agents delegate to child sessions and start top-level sessions,
  and how sessions move into Git worktrees and other checkouts.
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

# Work with child sessions and checkouts

Ask a session's agent to hand bounded tasks to child sessions, run independent
changes in their own checkouts, and mix harnesses and models on one problem. For
how sessions, context, and working copies relate, see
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
  during a long turn. Reports from several children and your own steer can reach
  the same model step; the parent need not reply to one before seeing the rest.
  If you stopped the parent, they wait until you
  [resume it](usage.md#steer-or-stop-a-turn). An interrupted child reports the
  interruption instead of a reply.
- **Messages:** a parent's correction steers a working child just like yours.
  Each message has its own receipt, and the parent can check when the child took
  it. See [`send_message`](tools.md#send_message) for how the parent checks
  delivery and which sessions it can message. A parent can stop a working
  child's turn with [`interrupt_session`](tools.md#interrupt_session), which
  does not pause the child.
- **Talking to a child:** select a child to read its transcript, answer its
  approvals, or send it a prompt. Its reply to you stays in the child. If the
  same turn also took input from another session, the parent gets a notice
  instead of the reply.
- **Settings:** a child takes its parent's harness, model, and effort unless the
  agent asks for others, and always its parent's permission mode. It runs in its
  parent's directory unless the agent names another existing directory. In
  [Manual and Auto](permissions.md#permission-modes), starting a child outside
  the parent's directory and its subdirectories requires your approval.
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

> Make a Git worktree on a new branch from your current commit, then start a
> child there. Have it implement the parser and report the branch when it's
> ready.

The child works on its own branch, without the parent's uncommitted edits. Its
report does not merge its branch.

## Start a separate top-level session

For independent changes rather than help with the current task, ask a top-level
session's agent to start separate top-level sessions. They appear alongside the
original session, not beneath it. See
[`create_top_level_session`](tools.md#create_top_level_session) for working copy
choices and the limits on what the originating agent can do.

## Work in another checkout

Agents make their own Git worktrees, jj workspaces, and clones, with the shell
commands they would use anywhere. To work in one, a session moves there with
[`set_directory`](tools.md#set_directory):

> Make a Git worktree for this fix on a new branch and move there.

From then, the session's shell commands run in the new directory, Auto checks
file and shell calls against it, and the file tree, **Changes**, and file links
show it. The harness itself keeps running where the session started. In Manual
and Auto, moving outside the current directory and its subdirectories requires
your approval; the approval shows the directory.

Archiving or deleting a session leaves its directory in place. Ask the agent to
merge its branch and remove the checkout when the work is done.
[Session cleanup](storage.md#session-cleanup) lists what each action leaves.
