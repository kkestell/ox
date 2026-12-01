# Review: native menus and in-context notification permission

## Scope and coverage

Base: `git merge-base origin/main HEAD`. Reviewed the uncommitted tree on branch `native` (the `macos/` changes, `README.md`, `docs/architecture.md`) against `agents/plans/2026-11-30-native-menus.md`, with the user's approval of every assumption in the plan. Contained client-only change, reviewed without child sessions.

Gaps:

- The menu items, shortcuts, enabled states, and the permission prompt need the user's desktop and macOS dialog; they were not run (plan: by the user).
- The `--snapshot` check against an isolated `oxd` was not run; the card and composer rendering is covered by reading the diff and the build.

## Summary

| ID | Severity | Category      | Action | Status | Title                                  |
| -- | -------- | ------------- | ------ | ------ | -------------------------------------- |
| F1 | Low      | Documentation | Fix    | Resolved | README sentence runs past the wrap     |

## F1. README sentence runs past the wrap

Low · Documentation · Fix · `README.md:107`

The edited line "and permission mode, and answers its tool approvals and questions, from buttons or the menu bar. It notifies" is longer than the paragraph's wrap.

### Evidence

`git diff README.md` shows the one changed line at about 110 columns; its neighbours wrap at 80.

### Action

Rewrap the paragraph. No test.

## Checks run

- `make mac-test`: 105 tests in 9 suites passed.
- `make mac`: built `macos/build/Ox.app`.
- Not run: menu, shortcut, and permission prompt checks (user's desktop); `make test`, `make e2e`, `make live` (no Go or web changes).

Read and found correct: one source in `Store` for send, stop, settings, approvals, and neighbours; Deny covers forms; `collapsed` toggling in the sidebar binding; the notifier's single authorization task and `waiting` drop; no requirement change, matching the plan.

## Verification 1

F1 resolved: `README.md` lines 104–107 are rewrapped within 80 columns.

## Verdict

Ready to commit.
