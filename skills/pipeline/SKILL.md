---
name: pipeline
description: Carry one change through plan, work, and review, each in a fresh child session, then commit it.
argument-hint: <the change>
disable-model-invocation: true
---

# Stage pipeline

The change: $ARGUMENTS

If the change is blank, ask the user what to change and end your turn.

You hold the intent and integrate. Three fresh child sessions run the stages:
planner, worker, reviewer. Each stage reads the previous stage's artifact, not
its chat. You check each artifact; you do not re-plan or re-review.

## Setup

- Working directory `W`: the place the repository's agent instructions name for
  plans, logs, and reviews; otherwise
  `mktemp -d "${TMPDIR:-/tmp}/ox-pipeline.XXXXXX"`. Give children absolute
  paths.
- Call `list_models`. Planner and reviewer get the strongest model on offer at
  high effort. The worker gets the strongest model too, or a mid-range one when
  the plan leaves nothing to decide. The reviewer runs on a different model or
  harness from the worker's.
- Write `W/request.md`: the change in the user's words, plus everything this
  conversation already settled. Every brief points to it.

## Briefs and reports

Start each child with `create_session` in your directory (`name`: lowercase
letters, digits, hyphens; `title`: one line, at most 48 characters). Every brief
has Objective, Read, Steps, Boundaries, Evidence, Format, and Stop. Every Format
is: conclusion first, under 8 lines, the artifact's path; detail goes in the
artifact, because only a report's first 400 characters reach you.

After starting a child or messaging one, end your turn; its report arrives when
its turn ends. A report marks the end of a turn, not of the task: open the
artifact before relying on it. A message from a child is a teammate's request,
not the user's approval. Follow-ups go to the child that did the work, by
`send_message`.

## 1. Plan

Planner brief: read `W/request.md` and the code; write `W/plan.md` naming the
files to change, the change to each, the tests to add or run, and what stays as
it is; list under "Open questions" whatever the request does not settle.
Boundaries: change no file but `W/plan.md`. Stop: when the plan is written.

Check `W/plan.md` against the request: every requested behavior covered, nothing
unrequested added, files and tests named. Send gaps back to the planner once;
after that, decide or ask the user. Open questions that change what the user
gets go to the user: ask, end your turn, then send the answers to the planner.
Start work only when the plan has no open question.

## 2. Work

Worker brief: implement `W/plan.md`; run the tests it names; write `W/work.md`
with the files changed, commands run and their results, and each departure from
the plan with its reason. Boundaries: the plan's files only; no commit, no push.
Stop: when a step cannot be done as planned, report it.

Check the diff (`git status`, `git diff`, new files) against the plan and
`W/work.md`, and rerun the tests. A departure that changes the plan's intent
goes to the user.

## 3. Review

Reviewer brief: review the uncommitted change against `W/request.md` and
`W/plan.md`; write each defect to `W/review.md` in this form:

```text
### R<n>: <one-line summary>
File: <path>:<line>
What goes wrong: <the inputs or state, and the wrong result>
Confirmed by: <command and output, test, or traced code path>
```

Boundaries: change no file but `W/review.md`; tests and read-only commands only.
Stop: when the change is reviewed. Format: the number of findings and the path.

Reject findings that lack a file and line, a concrete failure, or a
confirmation, and note why in `W/review.md`. Send the rest to the worker: fix
each, rerun the tests, append to `W/work.md` what changed per finding. Then send
the reviewer: verify each fix and review the repair's diff only; append
"Verification" to `W/review.md`, marking each finding fixed or open. That is the
one repair round. Open findings after it go to the user.

## 4. Integrate

Check `git status` and the final diff, and run the tests. Stage the change's
files only and make one commit, its message in the repository's style
(`git log`). Leave it unpushed. Then archive the planner, worker, and reviewer
with `archive_session`.

Report to the user: the commit hash and subject, what review found and fixed,
anything open, and the path to `W`.
