# Review: settings files, framing, Tailscale startup, zoom, and editor tabs

## Scope and coverage

Uncommitted changes in the `straightforward-bugs` worktree on base `6344197`
(`git merge-base origin/main HEAD`), against
`agents/plans/2026-11-30-straightforward-bugs.md`. Documentation edits checked
against `origin/main`'s `AGENTS.md` (`e3f7334`, #278), which assigns behavior a
user observes to `docs/functional-requirements.md` and has `docs/architecture.md`
link to it.

The change reaches `oxd`'s harness driving only through one flag value, so the
review ran in this session without concern reviewers.

Gaps:

- The phone checks (16px fields, no zoom on focus, pinch-zoom) need the user's
  phone.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                        |
| -- | -------- | ------------- | -------- | ------ | ------------------------------------------------------------ |
| F1 | Low      | Documentation | Fix      | Resolved | Architecture restates the Web access requirement's fallback  |
| F2 | Medium   | Settings      | Rejected | —      | An effort change could drop the `--settings` blanks          |
| F3 | Low      | Requirements  | Rejected | —      | Closing a tab in another group moves focus to the wrong strip |

## F1. Architecture restates the Web access requirement's fallback

Low · Documentation · Fix · `docs/architecture.md:543`

The Tailscale listener bullet gains "When the Tailscale address cannot be bound
at startup, `ox` logs why and serves the web address alone until its next
start." That is the user-observable behavior the **Web access** requirement now
states. Under `origin/main`'s `AGENTS.md`, `docs/architecture.md` owns
components, state owners, and cross-component rules; "Behavior a client or user
observes belongs to `docs/protocol.md` or `docs/functional-requirements.md`,
which it links," and a change replaces a restatement with a link.

The framing-headers sentence in the host-and-origin bullet stays: it states the
relay's boundary rule, which no other document owns.

### Evidence

`git show origin/main:AGENTS.md`, Documentation section, against the diff of
`docs/architecture.md`. The rebase onto `origin/main` will not conflict here:
#278 left both Web UI bullets unchanged and removed the "once all bind" line
above them.

### Action

Replace the added sentence with a link to the **Web access** requirement, or
drop it. No test.

## F2. An effort change could drop the `--settings` blanks

Medium · Settings · Rejected · `internal/claude/configure.go:41`

Ox changes effort on a running process with `apply_flag_settings`, which
overrides flag settings in process. If it replaced the `--settings` value, a
project's `env` `CLAUDE_CODE_EFFORT_LEVEL` would win again after the first
effort change.

### Evidence

Live probe, Claude Code 2.1.332, Haiku, in a directory whose
`.claude/settings.json` sets `env` `CLAUDE_CODE_EFFORT_LEVEL=max`, started with
`--effort=high` and `--settings` blanking it, then sent
`apply_flag_settings {"effortLevel":"low"}` before a prompt: Bash read
`CLAUDE_EFFORT=low`.

### Action

Rejected: the blanks survive an effort change.

## F3. Closing a tab in another group moves focus to the wrong strip

Low · Requirements · Rejected · `cmd/ox/web/src/TabArea.tsx:375`

`focusTab` focuses the active tab of the layout's focused group, not the
closing strip's group.

### Evidence

`GroupView` focuses its group on `pointerdown` and `focusin`
(`TabArea.tsx:229-230`), so any click or keyboard focus on a Close button makes
its group the focused one before the close runs.

### Action

Rejected: normal use cannot reach a close in an unfocused group.

## Checks run

- From `/ox-work`'s report on the final tree: `make test` passed; `make e2e`
  passed (316); `make live` passed `TestLive`, including the new "project
  settings" section, which fails without the blanks; `TestLiveUr` timed out
  once and passed on rerun with the approval spec; `dprint check` passed.
- This session: `go test ./internal/claude/ ./cmd/ox/` passed; the live
  `apply_flag_settings` probe in F2.
- Blocked: the phone checks need the user's phone.

## Verification 1

The same uncommitted tree on base `6344197`. The only edit since the review is
`docs/architecture.md`; every other file's diff is unchanged. `dprint check`
passed. No other suite observes a documentation edit.

| ID | Status   | Evidence                                                                                                                                                                       |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | The Tailscale listener bullet now links to [Web access](../../docs/functional-requirements.md#pages-and-connection) instead of restating it; the anchor holds on `origin/main` too. |

No new findings.

## Verdict

Ready to commit.
