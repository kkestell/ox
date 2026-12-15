# Bundle and install

## Plan

`.agents/plans/2026-12-15-005-bundle-and-install.md`

## Summary

Task 6 passed on macOS 27.2.1. Three original holders and their children survived three exchanges of the signed bundle. Without `setsid`, launchd ended all six on the first exchange. The ordinary installation was restored. This checkout was not clean.

## Decisions

- Copy the signed recovery bundle into the locked fixture before uninstalling. A second `make` could otherwise replace `target/bundle` before its test reaches the lock. Compare both recovery plists to the originals. Make writes stdout to an anonymous file rather than a pipe.
- Read subscriptions with `common::connect` and a split reader so every read gets the remaining hang budget and names the holder, build and byte offset. Verify all six deaths before fallback cleanup can cause any of them.

## Checks run

- `make lint`, `make test` — passed, including Linux lint and the unbundled ticker version. In an archive of `e677de1`, copying in the new CLI tests failed on the stand-in's status (1 instead of 2) and on the ticker rejecting `--version`.
- `make test-load` — 20 rounds × 40 suites, no failures.
- `make bundle CARGO_TARGET_DIR="$PWD/target/gate/alternate tree"` — all four executables there and their signed copies embedded `e677de1c180b-dirty-20261215T195206.108858000Z`, not the workspace release ID. `codesign --verify --deep --strict` passed.

## Manual verification

1. With no user holders, checked each last complete spike record, exclusive lock, `lsof` owner and `ps -ww -p PID -o command=`. Ran `make install` with both locks open. Removed only the verified `lines`, `lock` and empty spike directories. Both locks became available and PIDs 75428 and 89280 disappeared. No new spike appeared.

2. `make test-upgrade` — all IDs below have prefix `e677de1c180b-dirty-20261215T` and suffix `Z`. Original pairs in tick order: `shwwnrjh` 98689/98690, `dedhxt6l` 98695/98696, `czcfic64` 98701/98702. They kept the first build. Each probe reported its own row's new build. Final replay through exit passed.

   | Build | urd/ur | Last ticks | Probe and pair |
   | --- | --- | --- | --- |
   | 195548.479131000 | 98644/98646 | 5, 4, 4 | — |
   | 195553.400432000 | 98850/98852 | 37, 37, 35 | yutkuxbo 98894/98895 |
   | 195558.306124000 | 99067/99069 | 69, 69, 67 | lqqpquso 99110/99111 |
   | 195603.039162000 | 99293/99295 | 102, 103, 99 | anirtxfg 99338/99339 |
   | 195544.336331000 | 99367/99369 | ordinary recovery | — |

3. `UR_SEED_RUSTFLAGS='--cfg ur_skip_setsid' make test-upgrade` — failed specifically with `Disruption` on replacement 1 (195534.335360000, 98019/98021 → 195539.241445000, 98223/98225). Pairs 98062/98063, 98068/98069 and 98074/98075 all belonged to group 98019 and disappeared. Recovery 195529.794328000 answered at 98278/98280. `make test-skip-setsid` passed the inverted check.

4. In a scratch copy with separate Cargo targets, saved the signed unmodified `Ur.app` outside the mutation build. Changed one behavior at a time, restoring the source between runs:

   ```sh
   UR_RECOVERY_BUNDLE=/path/to/ordinary/Ur.app cargo test -p ur --test upgrade --locked -- --ignored --exact installed_upgrades_keep_three_holders --nocapture
   ```

   - Missing first placement failed to run the installed client. Freezing Make's ID failed `reused release ID`. Skipping re-registration or returning a stale observer welcome failed the expected daemon build. Changing either PID in the adopted row failed the corresponding `changed PID` assertion.
   - Skipping or repeating a tick failed `out-of-sequence tick`. Shifting a replay offset failed `noncontiguous output`. Suppressing adoption hung waiting for output after replacement (`i5oumysz`, byte 237). Suppressing ticks once the echo appeared hung at `d3nh4rck`, byte 89.
   - Leaving the old client running or reporting `dev` failed the client build comparison. Opening a duplicate connection failed `multiple clients`. Shipping only a stale replacement helper or lying only in `Started` failed the holder build comparison.
   - Restoring unconditional `setsid` under the fault cfg and running the same command with `upgrade_detects_holders_without_setsid` failed `the faulty seed survived the real upgrades`. All 17 runs restored the ordinary installation.

5. During `make test-upgrade`, selected only the installed client's window by the logged PID, before each new probe, and ran `screencapture -x -o -l <window-id> <file>`. Inspected `target/gate/visual1.png` and `visual2.png`. Both Ur and urd labels changed from 200742.077676000 to 200747.433623000. All three rows stayed Running: `bgtorxpd` ticks 2–5 → 27–30, `cspmap2x` 2–5 → 26–29, `yuaxi6ar` 1–3 → 23–26. Each tail showed its new echo. These were signed release windows, not the debug driver.

## Follow-up work

- After commit, repeat the installed gate and visual check from a clean checkout. This is the separate milestone gate.
