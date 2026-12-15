# Bundle and install

## Scope and coverage

Reviewed the staged change against [the plan](../plans/2026-12-15-005-bundle-and-install.md) and task 6 in `docs/roadmap.md`. No linked brief. Traced bundle assembly, registration and client replacement, the removal of the stand-ins, holder lifetime and adoption, output replay, fault injection and recovery. Checked the [work log](../work/2026-12-15-005-bundle-and-install.md) for live and mutation evidence.

Gaps:

- I did not repeat the real replacements, mutation campaign, release-window observations or load run. The work log records these on a dirty checkout. The separate clean-checkout milestone remains open.
- Ox reserves worktree creation. I used an isolated `git archive` of `e677de1` instead. The two installed tests stopped in recovery preflight on the old ticker, so neither exercised launchd on the base revision.

## Summary

No findings.

## Checks run

- `make lint`, `make test` and `git diff --cached --check` passed.
- Copied the new tests into the base archive. The ticker rejected `--version`; `urd stand-in` returned 1 rather than usage status 2. Both ignored upgrade tests also rejected `--version` with status 2 on the base binaries assembled in an ad-hoc signed debug bundle with a temporary home. Removed the archive afterward.
- Verified the installed bundle with `codesign --verify --deep --strict`. Its ticker reported the ordinary recovery ID ending `200736.897428000Z`. The launchd job had PID 48458 and no test-root overrides; the ordinary holders directory was empty.

## Verdict

Ready for task 6. The post-handshake echo and following tick distinguish new progress from replay. The negative check proves all six processes disappeared before cleanup can kill them.
