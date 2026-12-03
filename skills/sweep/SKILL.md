---
name: sweep
description: Survey a scope with read-only child sessions, confirm their findings, then fix the ones the user picks.
argument-hint: <scope and question>
disable-model-invocation: true
---

# Sweep, then fix fleet

Scope and question: $ARGUMENTS

If it is blank, ask the user what to survey and what to look for, and end your
turn.

## Setup

- Working directory `W`: the place the repository's agent instructions name for
  reviews; otherwise `mktemp -d "${TMPDIR:-/tmp}/ox-sweep.XXXXXX"`. Give
  children absolute paths.
- Split the scope into 2 to 6 areas (module, package, service, or concern) that
  cover it without overlap. Write `W/areas.md`: each area's name and paths.
- Call `list_models`. Surveyors get a mid-range model, or the strongest when the
  question takes judgment (security, concurrency, data integrity).

## Survey

Start one read-only child per area with `create_session` (`name`: lowercase
letters, digits, hyphens; `title`: one line, at most 48 characters). Brief:

- Objective: answer <question> for <area>.
- Read: <the area's paths>; `W/areas.md`, which says what each sibling covers.
- Steps: survey the area; confirm each finding; write `W/findings-<area>.md`,
  most severe first, at most 15 findings. Problems seen in a sibling's area go
  under "Outside my area", one line each.
- Boundaries: change no file but your findings file; read-only commands and
  tests only.
- Evidence: each finding as

  ```text
  ### <area>-<n>: <one-line summary>
  File: <path>:<line>
  Severity: high | medium | low
  What goes wrong: <the inputs or state, and the wrong result>
  Confirmed by: <command and output, test, or traced code path>
  ```

- Format: conclusion first, under 5 lines: the number of findings and the path.
- Stop: when the area is covered or 15 findings are written.

End your turn. Reports arrive as each child's turn ends; end your turn again
until every area has reported.

## Confirm

For each finding, open the cited code and check the claim; rerun its
confirmation when the code alone does not settle it. Mark it confirmed or
rejected, with the reason. A question about a finding goes to the child that
wrote it, by `send_message`, once. Merge duplicates, including the "Outside my
area" lines. Write `W/confirmed.md`: one numbered entry per confirmed finding,
with its form, its area, and the files a fix would touch.

Present the confirmed list to the user: number, one-line summary, file and line,
severity; the count rejected; the path to `W/confirmed.md`. Ask which to fix,
and end your turn. Fixing starts only from the user's choice.

## Fix

Assign every file the chosen fixes touch to exactly one fixer, one fixer per
area with chosen findings; a finding whose fix spans areas goes whole to one
fixer. Write the assignment to `W/fix-plan.md`. Start the fixers. Brief:

- Objective: fix findings <numbers> in `W/confirmed.md`.
- Read: `W/confirmed.md`; `W/fix-plan.md`, which says which files each sibling
  owns.
- Steps: fix each finding; run the area's tests; write `W/fix-<area>.md`: per
  finding, files changed and test results.
- Boundaries: edit only the files `W/fix-plan.md` assigns you; no commit, no
  push.
- Stop: when a fix needs a file you do not own or a decision, set that finding
  aside and report it.
- Format: conclusion first, under 6 lines: fixed, set aside, test result.

End your turn until every fixer has reported.

## Check

Read the combined diff against the chosen findings, then build and run the full
tests. Send each failure to the fixer that owns its file, once; what still fails
goes to the user. Once no fixer has a failure left to fix, archive the surveyors
and fixers with `archive_session`. Report: fixed, set aside, still open, the
checks run with their results, and the path to `W`. Leave the changes
uncommitted.
