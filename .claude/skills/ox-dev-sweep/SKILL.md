---
name: ox-dev-sweep
description: Sweep the whole Ox codebase for defects in behavior, checking every functional requirement, every workflow from Ox.app to its harness and back through reconnects, parking, and concurrent requests, every input Ox reads from outside its code, and the tests, docs, and dead code that misstate or hide behavior. Fans out to child sessions by workflow, by input source, and over the tests and docs, confirms and groups their findings, and writes the sweep in `agents/audits/`, marking each finding to plan, to record, or rejected with its reason. Fixes nothing. Never use it unless the user, or an agent acting on the user's request, invokes it.
argument-hint: "[scope: whole repository, or named workflows or inputs]"
---

Use this skill only when the user, or an agent acting on the user's request, invokes it. Never use it on your own initiative.

## Objective

Find the defects in Ox's behavior, and write a sweep that tells the user which to take through the [project workflow](../../../agents/workflow.md#changes). `/ox-dev-review` checks one change; this sweep checks the code as it is, against every requirement in `docs/functional-requirements.md`. `/ox-dev-audit` looks for the structures behind classes of defects; this sweep looks for the defects themselves, and for the tests that would not catch them, the documents that misstate them, and the code nothing reaches. Child sessions gather candidates. You confirm them, decide which share a cause, and give each one action, as [the workflow](../../../agents/workflow.md#findings) defines the outcomes:

- `Plan`: a confirmed defect, or a test, document, or piece of dead code, whose fix costs less than keeping it.
- `Record`: a confirmed defect that cannot be fixed yet, because it needs reproducing or depends on Claude Code behavior Ox cannot change.
- `Rejected`: speculative, not reached in normal use, a misreading of the intended behavior, or cheaper to keep than to fix. The reason is recorded so the next sweep does not raise it again.

Change no code, tests, or documentation. Edit and commit only the sweep file, push it to `main`, and open, edit, and close `bug` issues for its findings. Start other agents only as [Child sessions](#child-sessions) describes.

## Gather the evidence

1. Run `git status`. If the checkout has uncommitted changes, stop and report them to whoever asked for the sweep, as [the workflow](../../../agents/workflow.md#worktrees) describes. Then read `<sweep_scope> $ARGUMENTS </sweep_scope>`. With no scope, sweep the whole repository. Record the revision and the state of the working tree you sweep.
2. Read `AGENTS.md`, `docs/functional-requirements.md`, `docs/architecture.md`, `docs/protocol.md`, and both documents in `docs/harnesses/`.
3. Read the earlier sweeps and audits in `agents/audits/` and the `bug` issues, open and closed (`gh issue list --label bug --state all`). Do not raise a finding an earlier sweep, audit, or review rejected unless the evidence its reason rests on has changed. Skip a defect that an open `bug` issue records, unless what the issue waits on has changed.
4. Collect the defects fixed since the last sweep, or in all history if there is none: the closed `bug` issues, the `Fix` and `Record` findings in `agents/reviews/`, and the commits that fix behavior. Each one is a lead for the child whose workflow or input it touched, since the same failure often recurs on a neighboring path.

## Carve up the code

5. Split the sweep into workflow children, input children, and one tests and docs child, at most 13 together. A workflow child follows its workflows from their entry point in Ox.app to the outcome the user sees, through `oxd` and the harness, and owns the requirements those workflows deliver. An input child checks one source of input everywhere Ox reads it. The tests and docs child reads every test, document, and comment, and looks for code nothing reaches. A whole-repository sweep usually splits like this:
   1. Prompts and transcript: a prompt from the composer to the harness and back, stop, and attachments. **Sending prompts**, **Transcript**.
   2. Settings: a settings change on a running, idle, and parked session. **Settings**, **Configuration**.
   3. Approvals: an approval and a question, answered, refused, and left open across a reconnect. **Approvals**, **Notifications**.
   4. Sessions working together: child sessions, messages, and child reports. **Sessions working together**.
   5. Session lifecycle: create, resume, park and wake, archive, and delete. **Creating sessions**, **Persistence and parking**, **Archiving and deleting**.
   6. Connection: reconnect, two clients on one session, and the session list. **Connection**, **Session list**.
   7. Workspaces: workspaces, worktrees, and a session's file tree. **Workspaces**, **Files**.
   8. Daemon and harnesses: `oxd` startup and shutdown, and Ur and Pi turns with tool approval. **oxd**, **Ur**, **Claude Code**, **Pi**.
   9. Claude Code and Pi output: messages, requests and responses, hooks, exit, stderr, and launch flags, against `docs/harnesses/claude-code.md` and `docs/harnesses/pi.md`.
   10. Git and the filesystem: worktree and diff commands, file reads, paths, symlinks, sizes at stated limits, and the user's Git settings.
   11. Requests from outside: the socket, client requests, and the MCP forwarder, including malformed and out-of-order requests.
   12. Configuration, environment, store, and OpenRouter: configuration files, the inherited environment, the database across restarts, and OpenRouter's streams.
   13. Tests, docs, and dead code: the Go tests, Ox.app's tests, `docs/`, `AGENTS.md`, the skills, the `Makefile`, `scripts/`, and the comments throughout.
6. Assign every requirement in scope to exactly one workflow child: every requirement in `docs/functional-requirements.md` for a whole-repository sweep, and those the scope's workflows deliver for a narrower one. A requirement in scope that no workflow reaches is a gap to record.
7. If the scope does not fit in 13 children, cover the workflows and inputs whose failures cost the user most, and record what is left uncovered. Never imply a partial sweep covered the whole repository.

## Child sessions

8. Give each child its own detached worktree at the swept revision, made with `git worktree add --detach "${TMPDIR:-/tmp}/ox-dev-sweep/<child>" HEAD`, so the children's builds, tests, and probes cannot collide. Remove the worktrees, and archive the children with `archive_session`, once the children have answered.
9. Start one child per workflow group and input source, and the tests and docs child, and run them concurrently: an Ox session started with `create_session` on this session's model and effort. Brief each one in full; a child does not inherit this skill or your conversation. Give it:
   - Its worktree's absolute path and revision, and two sentences on what Ox is.
   - The files to read first: `AGENTS.md`, `docs/functional-requirements.md`, the sections of `docs/architecture.md`, `docs/protocol.md`, and `docs/harnesses/` its scope touches.
   - Its workflows and the requirements they deliver, by title, its input source and the code that reads it, or its tests and docs. Add the open `bug` issues and earlier rejections in its scope, and its leads from step 4. A lead is a suspicion, not a finding to prove.
   - The checks it can run. A child in a sandbox without network or sockets runs `go test -race ./<pkg>` and `node --test scripts/stack.test.mjs` directly, since `make test` downloads golangci-lint, and reports Ox.app, socket, and live checks as gaps.
   - Its concern from [Concerns](#concerns), the [child rules](#child-rules), and the [child report](#child-report), copied in full, and the path of `.claude/skills/ox-dev-plan/SKILL.md`, whose step 8 its concern names.
10. End your turn until every child has answered. A child's answer arrives as a report holding the first 400 characters of its final reply; read a longer one in full with `read_session`.

### Concerns

**Workflows.** For each workflow, list every asynchronous edge it crosses: a request and its reply, an event, a stream opening or closing, a timer, a process exit, a child report. For each edge, check the states normal use puts it in: a reconnect, navigation away and back, and the session parking. Skip orderings and failures that only an injected fault produces. Check that each requirement assigned to you holds through them, and that the Requirements and Settling concerns of `/ox-dev-plan` step 8 hold. State is changed only by its owner: the session goroutine in `oxd`, the `Store` in Ox.app, and races are judged as [the workflow](../../../agents/workflow.md#findings) says.

**Inputs.** For each place Ox reads your input source, list the forms the input takes in normal use, from the source's documentation, its observed behavior, and the settings a user may have, and check each one: the result Ox shows, the error it reports, the limit it keeps, and what it admits. Also check that:

- The Settings and Process I/O concerns of `/ox-dev-plan` step 8 hold.
- Listeners, file paths, process environments, and files outside Ox's own directories admit only the user and touch only what Ox owns.

**Tests, docs, and dead code.**

- **Hollow tests:** a test whose path or assertion does not reach the behavior it claims, as `AGENTS.md` ("Tests") requires: a test that passes without the behavior, a test of internals instead of the public interface, a test that hands a component the value its real caller would get wrong, or a live check that waits for an earlier event than the one it claims. Say which failure would still pass.
- **Comments and docs against the code:** what `AGENTS.md` ("Docs") rules out: a wrong or stale comment or document, a fact stated outside the document that owns it, history or correction narrative, references to plans or issues, and comments that restate the code. Check operational instructions, such as Makefile targets and the steps in `AGENTS.md`, by what they do. Say what a reader relying on the text would get wrong.
- **Dead code:** unused functions, exports, branches, files, settings, environment variables, flags, Makefile targets, protocol fields, and store columns that the linters in `make lint` do not report. Check every caller, Ox.app, the tests, and the configuration before calling something unused, and say what can be removed and what behavior stays.

### Child rules

- Change no files except temporary ones you remove before you answer, and make no git writes. Fix nothing, however small.
- Confirm a conclusion that turns on runtime behavior with the smallest check that reaches it: an existing test, a stand-in `claude` script, a probe against built binaries on a temporary socket and database, or a small live check against Claude Code with Haiku. Keep test state and output out of the checkout. When a check cannot run, say what stays unconfirmed.
- Report missing handling only when a requirement or a failure normal use reaches needs it.
- Report a candidate only with the steps a user takes in normal use to reach it. A candidate reached only by injecting a fault, scripting an unusual sequence, or changing the environment is not a finding.
- Follow your workflows across component boundaries, and send leads outside your scope to the parent in your report.
- Make one pass, and answer after about 40 minutes or 60 tool calls, whichever comes first, with the coverage you reached.
- Answer by ending your turn, with your conclusion first: your final reply reaches the parent. Start no sessions of your own, and propose no action for a finding.

### Child report

For a test, document, or dead code, give its exact locations, the callers and tests you checked, and what its lens asks you to say. For any other candidate, give its exact locations, the trigger normal use reaches, the owner of the state involved, the outcome the user sees, and the requirement it breaks by title, or the plain bug when none applies. Say whether each candidate was observed live, reproduced, or traced in the source. List unconfirmed leads separately. End with the edges, input forms, or files you checked, each assigned requirement and whether it holds, leads for other children, the coverage you reached, its gaps, and the checks you ran. A pass may find nothing.

## Confirm and weigh the findings

11. Confirm every candidate yourself against the current source, its callers, and its tests, including the guards and recovery around it. Where two children stopped at the same interface, follow the handoff yourself or record the gap. Revert every edit a check needs before you finish. Leave out what you cannot confirm. Reject a candidate whose trigger needs an injected fault, a contrived action, or an unusual environment, with that reason.
12. Check that every requirement in scope has a child's answer, and record each one without an answer as a gap.
13. Group candidates that one change at one cause would correct into one finding, across files and children, and keep failures that need independent changes apart.
14. Give each finding its severity, its origin, and its action:
    - **Severity**, as the template defines it.
    - **Origin**: the commit that introduced the defect, found with `git log -S` or `git blame`, and that change's review in `agents/reviews/` when there is one. Say when the origin is unknown.
    - **Action**, as the Objective defines it, weighing the cost of keeping the defect against the cost of the change. Plan at most the ten findings that cost the user most, and reject the rest as cheaper to keep than to fix. Whether the change would alter what the user sees is for `/ox-dev-plan` to settle with the user; note it, and do not ask.
15. Before you write, check whether the swept files changed during the sweep. Recheck the findings they affect, or record the gap. Report no stale line numbers.

## Write the sweep

16. Read this skill's `assets/_template.md` and write the sweep in `agents/audits/`, named `YYYY-MM-DD-sweep.md`.
17. Make each `Plan` finding complete enough to plan from: the defect, every place it appears, the evidence, the consequence, and the change at the cause. Record a candidate as a `Rejected` finding only when a later sweep or review would otherwise raise it again, and state the reason.
18. Group the `Plan` findings into changes, each one pull request through the project workflow: findings whose fixes share an owner or the same files form one change, and small unrelated fixes share one change. A finding gets its own change only when its fix is large enough to earn a plan, work, and review cycle. List the changes in the sweep's Changes section, highest-severity first, with the one to take up first. A change's pull request closes the issue of each finding it fixes.
19. Open one issue labeled `bug` for each `Plan` and `Record` finding, with `gh issue create --label bug`: a title naming the defect, one sentence on what goes wrong, and a link to the finding's section, `https://github.com/kkestell/ox/blob/main/agents/audits/<file>#<section>`, which resolves once the sweep is pushed. A `Record` issue also states the defect's worst cost, how it was found, and what it waits on. Close the issue of an earlier finding that has landed or that this sweep shows does not exist, and edit one this sweep shows is stale.
20. Commit the sweep file alone, with the sweep's title as the subject, and land it on `main` as [the workflow](../../../agents/workflow.md#worktrees) says for workflow and meta work.
21. Give the final response and stop.

## Final response

Reply in the form below and nothing else. Lead with the main point, write plainly, and leave out the candidates you ruled out without recording them and the steps you took.

```markdown
One or two sentences: what the sweep found, and the number of findings by severity and action.

| ID | Severity | Category     | Action   | Title                                  | Location                    |
| -- | -------- | ------------ | -------- | -------------------------------------- | --------------------------- |
| F1 | High     | Requirements | Plan     | Reconnect sends the first prompt again | `apple/Sources/OxKit/Store.swift:42` |
| F2 | Low      | Settling     | Rejected | A stalled reader holds its connection  | `internal/server/conn.go:8` |

**Sweep:** `agents/audits/YYYY-MM-DD-sweep.md`

**Commit:** https://github.com/kkestell/ox/commit/<sha>

**Changes:** each change, its findings, and their issues.

**Passed review:** each finding whose origin is a reviewed change, with the review.

**Not covered:** the workflows, inputs, or requirements left out, and why.

**Recommended finding** F1, Reconnect sends the first prompt again.
```

List every finding, `Plan` and `Record` findings first, each group by severity, highest first. If there are no findings, replace the table with `No findings warrant a change.` Omit Passed review when no finding came from a reviewed change, and Not covered when the sweep covered its whole scope. Recommend the highest-severity `Plan` finding by ID and title when there is one.
