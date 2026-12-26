---
name: ox-feature
description: Take an Ox feature from a short plan the user approves, through building and code review, to a merge into main.
argument-hint: "[feature]"
---

# Build an Ox feature

The checkout's `AGENTS.md` governs. This skill adds a plan before the code, and a report and a merge after the review. Write both in your reply, not in files, and leave out any heading that has nothing under it.

## 1. Plan

Read `AGENTS.md` and the code the feature touches. Then reply with a plan of at most half a page and stop until the user approves it.

```markdown
**You'll be able to:** what the user can do afterwards that they can't now.

**Out of scope:** what they might expect but won't get.

**Choices**

| Choice | I recommend | Why |
| --- | --- | --- |
| What happens to queued prompts when a turn fails? | Hold them until you send another prompt. | Otherwise a usage limit fails every one in turn. |

**Approach:** two to five sentences on where the code goes, what it reuses and what it deletes.
```

List each choice the user would notice in normal use: what they see and press, what an existing shortcut or default now does, what happens to their work, and any saved data they'd lose. Settle everything else yourself. Don't list rare cases to say you won't handle them.

## 2. Build

Build and check it the way `AGENTS.md` says. If the plan turns out wrong in a way the user would notice, ask. Otherwise do the sensible thing and mention it in the report. Commit in the task worktree. Don't merge yet, and never push.

## 3. Review

Start the review the way `AGENTS.md` says, on `chatgpt/gpt-6.3-astra` at high effort. Fix nothing when the review comes back.

Then have each bug it found judged. Start one child session per bug, all at once, on the `claude` harness with `claude-opus-5-6` at high effort, in an empty directory so it sees no project files. [judge.md](judge.md) has its message. Cleanups, tests and docs go to no judge.

## 4. Report

Reply with a report of at most one page and stop.

```markdown
**Built:** one or two sentences.

**Different from the plan:** what changed and why.

**Choices you haven't seen:** anything you decided along the way that the user would notice.

**Checks:** what you ran and whether it passed.

**Not checked:** what you couldn't or didn't try.

**Review**

| Finding | Judge | My view |
| --- | --- | --- |
| What happens to the user, in a sentence. | Skip | Fix. It happens every time you reopen a draft. |
| What a cleanup, test or docs change would improve. | Not a bug | Fix. It removes 15 lines. |

**When you install:** anything the user has to do or lose.
```

List every finding from the review, including the bugs the judge skipped or marked incomplete, and say where you disagree. The judge sees only the bug reports. You know the code and what the user asked for.

## 5. Merge

Fix only what the user chooses. Then merge into `main` the way `AGENTS.md` says, without asking again, and ask whether to install it with `make install-all`.
