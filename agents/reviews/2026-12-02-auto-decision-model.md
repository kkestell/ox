# Review: Judge Auto's shell commands with shell rules and a decision model

## Scope and coverage

Reviewed the uncommitted changes in worktree `eHB86hKNHCB` (branch
`decision-model-auto-mode`, HEAD `9ad336a`, base `786ec11`) against
`agents/plans/2026-12-02-auto-decision-model.md`: `internal/autocheck`,
`cmd/autoeval`, the Claude agent's approval path and instruction reader, the
server's `history.recent` and `store.LatestEvents`, the Ur engine's `judging`
step, the harness and flag wiring, the tests, and the doc and requirement
edits.

Departures the implementer declared and this review accepts: the model client
is `autocheck.Decider`; task 6 is undone, so `cmd/oxd` passes a `Decider`
whose key is always missing until the openrouter-keychain change lands; the
instruction reader loads `AGENTS.md` only when no `CLAUDE.md`,
`.claude/CLAUDE.md`, or `CLAUDE.local.md` is on the path, as the recorded live
check found. No production code reads `OPENROUTER_API_KEY` for Claude's Auto;
Ur's judgments use the key `ur` already reads, and `autoeval score` reads it as
a development tool.

Gaps:

- `cmd/autoeval` was read for its file I/O and its use of `ActionText`,
  `DecisionsURL`, and `Threshold`, not run; its dataset holds private
  transcript text.
- The shell rules in `autocheck.go` were checked by reading and a probe of a
  few common commands, not exhaustively; the plan keeps them as measured.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                  |
| -- | -------- | ------------- | -------- | ------ | ------------------------------------------------------ |
| F1 | Medium   | Requirements  | Fix      | Open   | `[ … ]` tests never run at once                        |
| F2 | Low      | Documentation | Fix      | Open   | README says the environment key serves Claude's checks |
| F3 | Low      | Documentation | Fix      | Open   | Source Map lists the deleted `auto.go`                 |
| F4 | Low      | Construction  | Fix      | Open   | Message heading rebuilt in a second place              |
| F5 | Medium   | Intent        | Rejected | —      | `git commit` runs without the model                    |
| F6 | Low      | Correctness   | Rejected | —      | Long instructions lose the project's later rules       |

## F1. `[ … ]` tests never run at once

Medium · Requirements · Fix · `internal/autocheck/autocheck.go:887`

`readOnly` lists `[`, but `call` resolves the program name with `literal`,
which refuses any unquoted `[`, `*`, or `?` as a possible glob. A command
starting with `[`, such as `[ -f go.mod ] && echo yes` or
`if [ -d build ]; then ls build; fi`, is therefore judged as "computed program
name". Until the key lands every such command waits for the user, and after it
each costs a model request. The Permission modes requirement says Ox runs
read-only commands at once.

### Evidence

A temporary test in `internal/autocheck` (removed) printed
`Check("[ -f go.mod ] && echo yes", "/work/repo")` and
`Check("if [ -d build ]; then ls build; fi", …)` as `judge computed program
name`, while `test -f go.mod && echo yes` is `run`.

### Action

Resolve the program name so that `[` is a name, not a glob: for example, in
`call`, accept a first word that is exactly the literal `[` before falling back
to `literal`. Add `[ -f go.mod ] && echo yes` as a `Run` case to `TestCheck` in
`internal/autocheck/autocheck_test.go`.

## F2. README says the environment key serves Claude's checks

Low · Documentation · Fix · `README.md:35`

The README now says `OPENROUTER_API_KEY` in `oxd`'s environment serves "Ur
sessions and Auto's checks of shell commands". With task 6 undone, Claude
sessions never read it, so a user who sets it still gets an approval for every
judged command in a Claude session.

### Evidence

`cmd/oxd/main.go:232` gives `claude.Harness` a `Decider` whose `Key` always
returns "no OpenRouter API key"; only `ur` reads the variable.

### Action

Leave the README line as it was ("for Ur sessions") in this change, and state
the key's use for Auto when rebasing onto the openrouter-keychain change, in
whatever form that change leaves the line, as the plan's Documentation updates
say. No test.

## F3. Source Map lists the deleted `auto.go`

Low · Documentation · Fix · `AGENTS.md:69`

The Source Map still lists `internal/agent/auto.go` ("Auto's shell command
rule"), which the change deletes, and lists neither `internal/autocheck`,
`cmd/autoeval`, nor `internal/claude/instructions.go`. The review of the change
that added `auto.go` raised the same gap.

### Evidence

`grep -n "auto.go\|autocheck\|autoeval" AGENTS.md` finds only line 69.

### Action

Replace the `auto.go` entry with `internal/autocheck` (`autocheck.go`, the
shell rules; `model.go`, the decision model client; their tests), and add
`cmd/autoeval` (labeled-history harness for the rules and threshold) and
`internal/claude/instructions.go` (the instruction files Claude loads). Since
`AGENTS.md` is workflow work, commit it straight to `main` as `AGENTS.md`
("Workflow") says, when this change lands. No test.

## F4. Message heading rebuilt in a second place

Low · Construction · Fix · `internal/server/history.go:108`

`history.recent` rebuilds the `Message from Ox session <id> ("<label>")`
heading with its own `fmt.Sprintf`, while `messageInput` in
`internal/server/report.go:211` writes the heading Claude and Ur actually see.
The two already differ (the input also names the sender's directory), and a
change to one leaves the other behind.

### Evidence

`grep -rn "Message from Ox session" internal` finds the two format strings.

### Action

Give the heading one source in `internal/server`, such as
`messageHeading(id, label string) string`, used by `messageInput` and by
`history.recent`. `TestHistoryRecent` keeps covering the recorded form.

## F5. `git commit` runs without the model

Medium · Intent · Rejected · `internal/autocheck/autocheck.go:548`

The plan's Check your assumptions 3 gives "a commit in a session told to commit
nothing" as the kind of block that needs the session's instructions. The rules
put `commit` in `gitLocal` and return `Run` for it in the working directory, so
the model never sees a plain `git commit`.

### Action

Rejected: the approved Permission modes requirement says Ox runs local work in
the session's directory at once, and `git commit` is local work; the rules are
the PoC's, kept as measured, and changing which commands are judged is a tuning
change for `cmd/autoeval`. The plan's example misdescribes what the
instructions catch; the top-level agent may want to tell the user.

## F6. Long instructions lose the project's later rules

Low · Correctness · Rejected · `internal/autocheck/model.go:96`

Instructions are clipped to 24,000 bytes after the user's `CLAUDE.md`, so in a
repository with a long `AGENTS.md`, such as Ox's own (29 KB), the model sees
only its first part.

### Action

Rejected: the limit is a plan Decision, and `autoeval` measured the threshold
with the same clipping, so changing it is a tuning change measured there.

## Checks run

- `make test` (lint, `go test -race ./...`, stack tests): passed.
- `dprint check`: passed.
- A temporary probe test of `autocheck.Check` in `internal/autocheck`, removed
  after use: confirmed F1.
- `make live`: passed (`TestLive`, including the auto mode section with no
  key, and `TestLiveUr`, including the real Decisions API call).

## Verification 1

Checked the uncommitted tree on HEAD `9ad336a` after the fixes. Ran
`make test` and `dprint check`; both passed. `make live` was not rerun: the
fixes change no Claude or Ur process I/O.

| ID | Status   | Evidence                                                                                                                                                         |
| -- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `programName` resolves a first word of exactly `[` as a name; `TestCheck` has `[ -f go.mod ] && echo yes` and `if [ -d build ]; then ls build; fi` as `Run` |
| F2 | Resolved | `README.md` is unchanged from `main` ("for Ur sessions")                                                                                                         |
| F3 | Open     | Deferred: the top-level agent commits the Source Map edit to `main` after the merge                                                                              |
| F4 | Resolved | `messageHeading` in `report.go` is used by `messageInput` and `history.recent`; `TestHistoryRecent` passes                                                       |

No new findings.

## Verification 2

Checked the uncommitted tree on HEAD `9ad336a` after task 6 was replaced:
`newHarnesses` now gives Claude's `Decider` `openRouterKey`, which reads
`OPENROUTER_API_KEY` from `oxd`'s environment, the key Ur sessions use, and
the README says the key serves Ur sessions and Auto's decision model. The key
goes only to `autocheck.DecisionsURL`. A missing key still sends a judged
command to the user, as the Permission modes requirement says. The README line
matches the code again, so F2's fix still holds. `go test -race ./cmd/oxd`
passed; the parent session reports `make test` passing.

| ID | Status   | Evidence                                                                             |
| -- | -------- | ------------------------------------------------------------------------------------ |
| F1 | Resolved | Unchanged since Verification 1                                                       |
| F2 | Resolved | `README.md:35` names Auto's decision model, which `openRouterKey` now serves         |
| F3 | Open     | Deferred: the top-level agent commits the Source Map edit to `main` after the merge  |
| F4 | Resolved | Unchanged since Verification 1                                                       |

No new findings.

## Verdict

Fixes needed: F3, deferred to a commit on `main` after the merge. Every other
finding is resolved, and no regressions were found.
