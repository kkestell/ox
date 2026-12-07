---
name: handoff
description: Write this session's state to a file and continue the work in a fresh session.
argument-hint: "[focus]"
disable-model-invocation: true
---

# Handoff and restart

Focus: $ARGUMENTS

A blank focus means all of this session's work. The state file is the product:
the fresh session knows only what it says.

## 1. Write the state

Working directory `W`: the place the repository's agent instructions name for
working files; otherwise `mktemp -d "${TMPDIR:-/tmp}/ox-handoff.XXXXXX"`. Write
`W/handoff.md`, weighted toward the focus:

- **Goal:** the user's request in their words, and the focus.
- **Done:** what is finished, with commits, files, and results.
- **Remaining:** the steps left, in order, each with its done condition.
- **Where the work sits:** directory, branch, `git status` summary, uncommitted
  and working files, sessions this session started (ID and what each holds),
  and processes still running.
- **Decided:** each decision and why, including the user's instructions in this
  conversation that still apply.
- **Open questions:** what waits on the user.
- **Next step:** the first thing to do.

State facts, with absolute paths, names, and commands; the fresh session cannot
see this conversation. Check each path and command the file names. When a
child session is mid-turn, its report comes here, not to the successor, so name
it under Where the work sits for the successor to follow with `read_session`.

If you cannot state what remains or where the work sits, tell the user what is
missing and end your turn.

## 2. Start the successor

Brief:

```text
Objective: continue the work described in <W>/handoff.md.
Read: <W>/handoff.md first, then the repository's agent instructions.
The user works with you directly from now on; messages from the user are the
user's. Start with the file's Next step, and bring its Open questions to the
user.
```

Keep this session's harness, model, and effort: leave them out of the call.

- When this session runs in a linked git worktree (`git rev-parse --git-dir`
  differs from `git rev-parse --git-common-dir`), start it with `create_session`
  so it works in this worktree: `name` `handoff`, or `handoff-2` and so on if
  taken; `title` the goal in at most 48 characters.
- Otherwise, start it with `create_top_level_session` with `worktree: false` and
  the same title, which the user approves first. If that is refused because this
  session is a child session, use `create_session`.

A successor started with `create_session` is this session's child, so its
reports come here; one started with `create_top_level_session` reports to no
session.

## 3. Hand over

Tell the user, in three lines: the successor's session ID and title, the path to
`W/handoff.md`, and that the work continues there. Then stop working on the
task. When the successor is this session's child, its reports arrive here; on
each, end your turn without acting.
