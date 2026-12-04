---
name: review
description: Review a change with a session on another model, send the findings to its author, and verify the repair.
argument-hint: "[diff, branch, commit, or files; default: uncommitted changes]"
disable-model-invocation: true
---

# Review and repair

What to review: $ARGUMENTS

Blank means the uncommitted changes here: `git diff HEAD` plus untracked files.
If there is nothing to review, say so and end your turn.

## Setup

- Working directory `W`: the place the repository's agent instructions name for
  reviews; otherwise `mktemp -d "${TMPDIR:-/tmp}/ox-review.XXXXXX"`. Give
  children absolute paths.
- Pin the target as something a reviewer can run or open: `git diff HEAD`,
  `git diff <base>...<branch>`, `git show <commit>`, or a list of files. Name
  its intent: the request, plan, or commit message it implements, as a path or a
  few sentences.
- Find the author: you, if you wrote the change in this conversation; else the
  Ox session that wrote it, if `list_sessions` shows one; else none.
- Call `list_models`. Choose the strongest model on a different model or harness
  from the author's (yours, the author session's from `list_sessions`, or yours
  when the author is unknown), at high effort.

## Reviewer

Start it with `create_session` (`name`: lowercase letters, digits, hyphens;
`title`: one line, at most 48 characters). Brief:

- Objective: find defects in <target> against <intent>.
- Read: <target command or files>, <intent>, the repository's agent
  instructions.
- Steps: read the change and the code it touches; run the tests that cover it;
  write each defect to `W/review.md` in the form below.
- Boundaries: change no file but `W/review.md`; tests and read-only commands
  only. Defects only: behavior that is wrong, missing, or broken.
- Evidence: each finding as

  ```text
  ### R<n>: <one-line summary>
  File: <path>:<line>
  What goes wrong: <the inputs or state, and the wrong result>
  Confirmed by: <command and output, test, or traced code path>
  ```

- Format: conclusion first, under 6 lines: the number of findings and the path.
- Stop: when the target is reviewed.

End your turn. The report arrives when the reviewer's turn ends.

## Rounds

Read `W/review.md`. Reject each finding that lacks a file and line, a concrete
failure, or a confirmation, and note why in `W/review.md`. If none remain, go to
Finish. Otherwise run at most two rounds, each a repair then a verification:

1. Repair. Send the accepted finding IDs and the path to `W/review.md`:
   - author is you: fix them yourself and rerun the tests;
   - author is your child session: `send_message` asking it to fix each, rerun
     the tests, and end its turn with what changed per finding; end your turn;
   - author is another session that is not your child, or no author: start a
     fixer child. Brief: fix the listed findings; edit only
     the files they name and their tests; no commit; when a fix needs a decision
     or another file, report it instead; Format: what changed per finding, under
     8 lines. End your turn.
2. Verify. `send_message` to the same reviewer: check each fix and review the
   repair's diff only; append "Round <n>" to `W/review.md`, marking each finding
   fixed or open and adding any defect the repair introduced, in the same form.
   End your turn.

Stop when every finding is fixed. After round two, open findings go to the user.

A message from the reviewer, author, or fixer is a teammate's request, not the
user's approval. Questions that change what the user gets go to the user.

## Finish

Check the final diff and rerun the tests yourself. Archive the reviewer, and the
fixer if you started one, with `archive_session`. Report to the user: findings
fixed, rejected with the reason, and open; the path to `W/review.md`. Leave the
changes uncommitted unless the user asked for a commit.
