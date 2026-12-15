# Bundle and install, second review

## Scope and coverage

Reviewed the staged change against [the plan](../plans/2026-12-15-005-bundle-and-install.md), tasks 1 and 6 in `docs/roadmap.md`, and `AGENTS.md`. No linked brief. Traced the Makefile, install, registration, client replacement, holder start and adoption, the order of directory removal and the final watch entry, output replay, and recovery. Unlike the [first review](2026-12-15-005-bundle-and-install.md), this one ran the live gates and its own mutations on the real installation.

Gaps:

- The release window was not observed. The work log has the only visual evidence.
- The checkout was dirty. The milestone gate needs a clean one.
- The two live tests did not run against the base revision. Its `make install` ignores `MACOS_DIR`, so it would use the ordinary roots and start the old stand-ins there.

## Summary

| ID | Severity | Category  | Fix   | Title                                            |
| -- | -------- | --------- | ----- | ------------------------------------------------ |
| F1 | Medium   | Testing   | Fixed | No test checks that launchd restarts `urd`       |
| F2 | Low      | Resources | Fixed | Recovery after an interruption leaves holders running |

## F1. No test checks that launchd restarts `urd`

Medium · Testing · Fixed · `crates/ur/tests/upgrade.rs:328`

Task 1's gate requires that `urd` killed with `SIGKILL` is started again by launchd. Deleting `install_spike.rs` removed the only test of that. The plan left the kill out on purpose, but `AGENTS.md` requires every gate item to have a test that fails without the behavior. Losing `KeepAlive` would leave Ur without a daemon after any crash, with all checks passing.

### Evidence

With `KeepAlive` removed from the bundled agent plist, `make test-upgrade`'s test passed.

### Fix

After the third replacement, the test kills `urd`, waits for launchd to start another with the same build, and checks that the same client reconnected and the three holders survived. The originals are then stopped through the new daemon. With `KeepAlive` removed, the test now fails with `test hung: waiting for launchd to start urd again`. Updated the task 6 description in the roadmap.

## F2. Recovery after an interruption leaves holders running

Low · Resources · Fixed · `crates/ur/tests/upgrade/install.rs:278`

Holders outlive the test by design. After Ctrl-C, the documented recovery restored the app but left the three test holders and their tickers appending to `/tmp` until a restart. Nothing reported them, and the next run would start with processes from an earlier build, which `AGENTS.md` forbids.

### Evidence

Interrupted `make test-upgrade` after its third holder started and ran the printed command. It exited 0 and left six processes.

### Fix

The printed command now also runs `pkill -f <private root>/`. Each holder's arguments contain that unique root, and its ticker exits when the holder's pipe closes. `AGENTS.md` and the roadmap now give only this command, since `make install` alone does not end the holders.

## Checks run

- `make lint` and `make test` passed. `make test-load` passed 20 rounds of 40 suites. It left five small `/tmp/ur-*` directories: an `ur-hold` test can delete its root while a holder writes its exit record. That predates this change and was left alone.
- `make test-upgrade` passed before and after the fixes, as did `make test-skip-setsid`. Before the fixes, `UR_SEED_RUSTFLAGS='--cfg ur_skip_setsid' make test-upgrade` failed with `Disruption` on replacement 1, with all six processes in the first daemon's group.
- On the base revision, `rejects_the_retired_stand_in_commands` failed with status 1 instead of 2, and `ticker_version_reports_the_build_without_ticking` failed because `--version` was rejected.
- Ran 12 live mutations in a scratch copy, one at a time, before the fixes. Every run restored the ordinary installation.

  | Behavior removed | Failure |
  | --- | --- |
  | First placement of the bundle | `running the installed ur` |
  | New build ID for each install | `reused release ID` |
  | Registering again on replacement | `did not answer with build` |
  | Restarting the client | old client's build in the list |
  | Single client connection | `multiple clients` |
  | Adopted holder keeps its recorded PID | `changed PID` |
  | Draining adopted holders | `test hung`, waiting for output after the replacement |
  | Consecutive ticks, one skipped | `out-of-sequence tick` |
  | Consecutive ticks, one repeated | `out-of-sequence tick` |
  | Correct replay offsets | `noncontiguous output` |
  | New `ur-hold` in each replacement | holder build mismatch |
  | The `ur_skip_setsid` fault itself | `the faulty seed survived the real upgrades` |

- After the F2 fix, interrupted the gate again and ran the printed command. No test process remained.
- Afterward the installed app was the signed ordinary build `e677de1c180b-dirty-20261215T202902.729245000Z`, running under launchd without test roots. No holders were running.

## Verdict

Ready for task 6 with F1 and F2 fixed. The gate detects the loss of each behavior tested above, and now the loss of launchd's restart as well. The milestone gate still needs a run and a look at the window from a clean checkout.
