# Offer Worktree only in workspaces that are Git repositories

## Scope and coverage

Uncommitted changes on `worktree-only-in-git`, base `14ee1ed7781c5e442583042216a55489c3c70a6c`, against `agents/plans/2026-11-30-worktree-only-in-git.md` (issue #272). The change is contained: web client and e2e specs only, plus the approved *Worktrees* text. Reviewed without child sessions.

Gaps:

- `make test` (Go) and `make live` were not run: the change touches no Go code or Claude driving.
- No phone check; the change adds no layout.

## Summary

No findings.

## Checks run

- Intent: `docs/functional-requirements.md` *Worktrees* matches the plan's New text word for word; no other requirement edit.
- Construction: `location()` feeds both the `Select` value and `control.create`; the offered options derive from the same `worktreeOffered()`; the draft's saved choice is untouched. `notRepository` matches `errNotRepository` and `docs/protocol.md`.
- `make e2e`-equivalent (`npm run e2e` in `cmd/ox/web`): 310 passed, 4 skipped, including the three new or changed specs and the drafts spec.

## Verdict

Ready to commit.
