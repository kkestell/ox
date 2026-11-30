# Review: Pull requests tab in the session list

## Scope and coverage

Uncommitted changes in the `gh-pull-requests` worktree on base `4da0c9d`
(`git merge-base origin/main HEAD`), checked against
`agents/plans/2026-11-29-gh-pull-requests.md` and the implementation decisions
the parent approved: the `oxd` `-github-api` flag with a stand-in `gh` and
GraphQL server in e2e, a pull request both searches return for one account
listed once as Review requested, and gh errors prefixed with the failing gh
command.

Reviewed in this session without concern reviewers: the change adds one
stateless method, a client-owned cache behind its own mutex, and a web client
panel, and touches no session state, persistence, or harness driving.

Gaps:

- `/ox-work`'s Tests proved and Checks were not passed on. The guards were
  spot-checked by removal instead (see Checks run).
- The `make dev` check against the user's real accounts was not run; the parent
  asked that it not be started.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                     |
| -- | -------- | ------------- | -------- | ------ | --------------------------------------------------------- |
| F1 | Low      | Testing       | Fix      | Open   | No test stops the poll while the session list is closed   |
| F2 | Low      | Documentation | Fix      | Open   | The runtime overview omits gh and GitHub                  |
| F3 | Low      | Construction  | Rejected | —      | `server.New` accepts a nil GitHub client                  |

## F1. No test stops the poll while the session list is closed

Low · Testing · Fix · `cmd/ox/web/src/Sidebar.tsx:558`

`PullRequests` mounts only while its tab is selected and the session list
shows (`tab() === "pull_requests" && !props.hidden`). That guard is what keeps
**Pull request updates** ("not at all while none does") true when the user
closes the session list with Pull requests selected. No test observes it.

### Evidence

With `&& !props.hidden` removed, all 12 tests in `e2e/pullRequests.spec.ts`
pass. "The tab choice survives closing and reopening the session list" checks
only `aria-selected`.

### Action

Keep the guard. Add a `clocked` case to `e2e/pullRequests.spec.ts`: open Pull
requests and wait for its request, close the session list, run the clock 20
seconds and expect no `github/list_pull_requests` request, then reopen it and
expect one at once.

## F2. The runtime overview omits gh and GitHub

Low · Documentation · Fix · `docs/architecture.md:8`

`oxd` now runs `gh` and posts to `api.github.com`. The Runtime overview diagram
lists every process and service `oxd` talks to and does not show these.

### Evidence

`docs/architecture.md:8-30`: the flowchart's `oxd` edges reach the database,
Claude, ur, ox-mcp, and the fake harness only.

### Action

Add a node for gh and GitHub's GraphQL API and an edge from `oxd` to it, such as
`oxd -- "gh CLI, GraphQL over HTTPS" --> github["GitHub (gh + api.github.com)"]`.
Run `make docs`.

## F3. `server.New` accepts a nil GitHub client

Low · Construction · Rejected · `internal/server/server.go:71`

The test callers pass `nil`, which panics if `github/list_pull_requests`
reaches it.

### Action

Rejected: only tests pass `nil`, none of them calls the method, and the test
that does sets a real client. `oxd` always builds one from `-github-api`.
Building the client inside `New` would still need the endpoint passed in.

## Checks run

- `make test`: golangci-lint 0 issues; all Go packages pass with `-race`; 75
  Node tests pass. Biome's 20 `noDescendingSpecificity` warnings in
  `style.css` match the base exactly.
- `make e2e`: 301 passed, 4 skipped.
- Removing the head-commit check from `changesOnHead` fails
  `TestClassification` (`changes-on-older`).
- Removing the `seen` dedupe fails `TestAccountsMergedNewestFirst`.
- Removing the `GH_TOKEN`/`GITHUB_TOKEN` filter fails the `internal/github`
  tests.
- Removing `&& !props.hidden` in `Sidebar.tsx`: `e2e/pullRequests.spec.ts`
  still passes (F1).
- Every edit was reverted and `bin/` rebuilt from the restored source.
- Requirements diff matches the plan's Requirement changes word for word.

## Verification 1

Uncommitted changes on `4da0c9d` (still `origin/main`), after `/ox-work fix`.

| ID | Status   | Evidence                                                                                                                                                     |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | "the list is not asked for while the session list is closed" in `e2e/pullRequests.spec.ts` fails with `&& !props.hidden` removed and passes with it (13/13). |
| F2 | Resolved | The Runtime overview flowchart has a GitHub node and an `oxd` edge to it.                                                                                    |

No new findings.

Checks run:

- `make e2e`: 301 passed, 1 failed, 4 skipped. The failure is
  `e2e/session.spec.ts:828` "Jump to bottom shows only while scrolled up"
  (the button is still there after scrolling back down). Run 20 times with
  `--repeat-each 20`, it fails 7 of 20 on this tree and 7 of 20 on the base
  `4da0c9d` in a temporary worktree. It is a flake already on `main`, it
  touches no sidebar code, and this change does not cause it.
- `e2e/pullRequests.spec.ts`: 13 passed.

## Verdict

`Ready to commit`: F1 and F2 are resolved. The flake in
`e2e/session.spec.ts:828` is already on `main`.
