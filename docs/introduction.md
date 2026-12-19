---
covers: >-
  Explanation of Ox's model: workspaces, sessions and their families, each
  session's context, and the working copies sessions run in.
does_not_belong:
  - >-
    Steps for adding workspaces, starting sessions, and organizing the sidebar,
    which docs/usage.md covers.
  - >-
    Steps for delegating to child sessions and working in worktrees, which
    docs/teamwork.md covers.
  - >-
    What keeps running when the page closes, and parking, which
    docs/lifecycle.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers, and file
    locations, which docs/storage.md covers.
  - >-
    The MCP tools, which docs/tools.md covers, and the daemon protocol, which
    docs/dev/protocol.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Sessions, context, and working copies

**Conversations and files are separate choices.** Each session has its own
conversation and runs in a directory. Two sessions can know entirely different
things while they edit the same folder, or work in separate Git worktrees on
separate branches.

## Workspaces and sessions

A **workspace** is a folder on your Mac that you add to Ox. A **session** is a
conversation with one harness, Claude Code, Pi, or the Antigravity CLI, in a
workspace. The harness is fixed when the session starts; its model and effort
can change later. Sessions live in `oxd` on your Mac, so every browser that
opens Ox sees the same workspaces and sessions.

Sessions you start are **top-level sessions**. A session's agent can start
**child sessions** for bounded tasks, and a child can start children of its own,
up to [`max_child_depth`](configuration.md#fields) levels below its top-level
session. A parent and its children form a family, grouped beneath the parent in
the sidebar.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/teamwork-desktop-dark.png"
  >
  <img
    src="images/teamwork-desktop-light.png"
    alt="A parent session's transcript with its child sessions' reports, beside a sidebar listing its children and grandchildren beneath it"
  >
</picture>

A child is a full session with its own transcript and sidebar row. You can open
its transcript, answer its approvals, and send it prompts of your own. A child's
reply to work its parent gave it goes to the parent as a
[report](teamwork.md#delegate-to-child-sessions); a reply to your own prompt
stays in the child.

## Context

A session's context is its harness's conversation: the prompts, replies, and
tool results the model has seen. Sessions share none of it. **`/clear`** starts
fresh model context in the same session. Ox keeps the transcript even when you
[clear or compact the conversation](usage.md#run-slash-commands-and-skills).

A child starts with fresh context. The message its parent writes is all it knows
of the parent's conversation. That keeps a long task from filling one context
window, and it gives a reviewer the code to judge rather than the author's
reasoning. A child can run any configured harness and model, so a Claude Code
parent can hand a review to a Pi child.

## Working copies

A top-level session in a Git workspace runs in one of two working copies:

| Working copy     | What sessions share                                                                                          | Suits                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **Work Locally** | The workspace folder: its working files, index, and checked-out branch.                                      | Exploring, reviewing uncommitted edits, and tightly coordinated work. |
| **New Worktree** | The commit the worktree started from. Each session gets its own folder, index, and `ox/<session ID>` branch. | Independent changes that merge later.                                 |

In a shared folder, an edit or a branch switch by one session affects every
session working there. A new top-level worktree starts from the workspace's
current commit, so a task that depends on uncommitted edits needs those edits
committed first, or the shared folder.

By default, children run in their parent's directory, sharing its changes even
when the parent works in a worktree. A child can instead start in a new worktree
from its parent's current commit, which may differ from the workspace's commit.

A worktree separates a session's edits. Every agent runs as your user, with your
credentials and your whole file system; [permission modes](permissions.md)
govern what it may do without asking.

To put this to work, see [Work with child sessions and worktrees](teamwork.md).
