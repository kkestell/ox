# Review: park time, web address, Tailscale port, and Claude's path in config.json

## Scope and coverage

Uncommitted changes on `config-settings` against base `15456b0` (`git merge-base origin/main HEAD`), checked against `agents/plans/2026-11-28-config-settings.md`. The working tree held the 26 modified files the implementer listed, plus the plan.

The change touches configuration loading and how `oxd` starts Claude, but adds no asynchronous edge, state owner, or protocol message. It was reviewed in this session without concern reviewers.

Gaps:

- None material.

## Summary

| ID | Severity | Category | Action   | Status | Title                                                   |
| -- | -------- | -------- | -------- | ------ | ------------------------------------------------------- |
| F1 | Low      | Testing  | Fix      | Resolved | No test sees `oxd` pass the configured command to Claude |
| F2 | Low      | Intent   | Rejected | —      | Existing configuration files stop `oxd` and `ox` starting |

## F1. No test sees `oxd` pass the configured command to Claude

Low · Testing · Fix · `cmd/oxd/main.go:138`

`newHarnesses` passes Claude's configured `command` to `claude.Harness`. `TestHarnessRunsCommand` proves the Claude package runs whatever command it is given. No test proves `oxd` gives it the configured one. If `newHarnesses` ignored `command` and passed `"claude"`, every test would still pass, and a user who set an absolute path would silently get whichever `claude` is first on `PATH`.

### Evidence

Replacing `claude.Harness(c.Command, …)` with `claude.Harness("claude", …)` in `newHarnesses` and running `go test -race ./cmd/oxd/` passes. `TestConfiguredThinkingSummariesReachClaude`, the one test that starts Claude through `newHarnesses`, puts its stand-in on `PATH` as `claude` and configures `Command: "claude"`. That is the same value the hard-coded name would produce.

### Action

In `TestConfiguredThinkingSummariesReachClaude` (`cmd/oxd/main_test.go`), configure `Command` as the stand-in's absolute path, under a name other than `claude`, and stop adding its directory to `PATH`. The test then guards both settings `newHarnesses` passes through. Confirm it fails with `"claude"` hard-coded in `newHarnesses`.

## F2. Existing configuration files stop `oxd` and `ox` starting

Low · Intent · Rejected · `internal/config/config.go:125`

A configuration file written before this change has no `auto_park_minutes`, `web_address`, or Claude `command`. `oxd` and `ox` refuse to start with it, including `make dev` in the main checkout and in any worktree whose `.state/config.json` already exists.

### Action

Rejected. The plan's "Existing configuration files" decision is the user's settled rule, and the refusal names the missing setting. Worktree `.state` is disposable test state.

## Checks run

- `make test` on the final tree: passed.
- Mutation: `newHarnesses` with `"claude"` hard-coded in place of `c.Command`. `go test -race ./cmd/oxd/` passed, which is F1. Restored.
- Taken from `/ox-work`'s final response and consistent with the tree: `make e2e` passed (256 passed, 4 skipped), `make live` passed, and `make dev` in this worktree was checked in headless Chrome. There, `ox` printed the free-port URL, the page loaded, and `/events` reached `oxd`. The proofs it reports for the new config, `checkConfig`, scene, and command tests cover the remaining guards.

## Verification 1

Working tree on `config-settings`, base `15456b0`. Since the review, only `cmd/oxd/main_test.go` changed. `TestConfiguredThinkingSummariesReachClaude` became `TestConfiguredSettingsReachClaude`. It configures the stand-in by absolute path as `my-claude`, with `PATH` set to an empty directory.

| ID | Status   | Evidence                                                                                                                                 |
| -- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `TestConfiguredSettingsReachClaude` passes. With `"claude"` hard-coded in `newHarnesses`, it fails: `exec: "claude": executable file not found in $PATH` |

No new findings. `make test` passed on the final tree, with 0 lint issues.

## Verdict

`Ready to commit`: F1 resolved; F2 rejected.
