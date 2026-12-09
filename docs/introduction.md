# Sessions, context, and worktrees

**A separate conversation does not mean separate files.** Each session owns its
own conversation history and points to a working directory. Two agents can hold
completely different context while reading or editing the same folder—or work in
separate Git worktrees on independent branches.

## Workspaces, top-level sessions, and children

A **workspace** is a project folder on your Mac. Sessions you create yourself
are **top-level sessions**. Any session can delegate bounded subtasks to **child
sessions** through Ox's MCP tools, up to `max_child_depth` levels deep (default
`2`).

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/teamwork-dark.png"
  >
  <img
    alt="Nested child sessions in Ox's sidebar alongside inter-session messages in the parent transcript"
    src="images/teamwork-light.png"
  >
</picture>

Unlike hidden subagents inside a single CLI turn, every Ox child session is a
first-class conversation in the sidebar. You can inspect its transcript, answer
its permission prompts, or speak to it directly.

## Fresh context vs. shared context

Child sessions in Ox always start with **fresh context**: they receive their
parent's assignment and local project instructions, not the parent's full
conversation history.

- Fresh context keeps independent reviews unbiased—a reviewer reads the actual
  code rather than repeating the author's rationale.
- Fresh context keeps long tasks from filling one context window; each child
  spends its window on its own bounded slice.
- Because children can use any configured harness or model, a Claude Code parent
  can delegate research, implementation, or review to Ur or Pi children.

## Shared checkout vs. Git worktrees

| Arrangement      | What sessions share                                                                                                     | Best suited to                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Work Locally** | Working files, staged index, and checked-out branch.                                                                    | Read-only exploration, reviewing uncommitted edits, or tightly coordinated changes. |
| **New Worktree** | Committed starting point (`HEAD`); each top-level worktree session gets its own directory and `ox/<session-id>` branch. | Parallel feature work or fixes that should not collide with your main checkout.     |

- A new worktree starts from the workspace's current commit (`HEAD`), not its
  uncommitted edits. Commit prerequisites first or use **Work Locally** if the
  task depends on uncommitted files.
- Child sessions inherit their parent's working directory, so a parent and its
  children collaborate inside the same worktree (or local checkout).
- Supply gitignored local files (such as `.env`) to new worktrees via
  [`.worktreeinclude`](teamwork.md#copy-ignored-files-with-worktreeinclude).
- Worktrees separate edits, not filesystem permissions. Agents run locally with
  your user account and credentials; use [permission modes](permissions.md) to
  govern what commands run automatically.

## How agents communicate

Ox gives every harness the same 8 MCP tools (`list_models`, `list_sessions`,
`read_session`, `create_session`, `send_message`, `archive_session`,
`unarchive_session`, and `create_top_level_session`):

- **Direct messages:** a parent can message its direct children with
  `send_message` (waking a parked child).
- **Reading other sessions:** any session can read a compact transcript of
  another session with `read_session` without waking a parked session.
- **Automatic completion reports:** when a child finishes a turn (or exits
  unexpectedly), `oxd` queues a report for its parent containing the first 400
  characters of the child's reply (with a hint to call `read_session` for more).
  Reports are delivered in batches as soon as the parent is idle, background, or
  parked (waking a parked parent).
- **Drop notices:** if a queued message is dropped before being taken (for
  example, when you stop a turn or the recipient exits), `oxd` notifies the
  sender.
- **Security boundary:** messages and reports from other sessions are explicitly
  attributed as coming from another session, never from the user, and cannot
  approve tool calls.

For practical prompts and workflows, see
[Work with a team and worktrees](teamwork.md).
