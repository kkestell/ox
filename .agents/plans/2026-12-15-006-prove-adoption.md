# Prove adoption without reading the archive (Milestone 1.5, task 1)

## Goal

[Task 1](../../docs/roadmap-1.5.md#1-prove-adoption-without-reading-the-archive): the restart, skipped-adoption and installed checks must stop depending on SQLite, `Subscribe` and tick counting, and still fail when adoption breaks. They pass against today's production code. No production code changes.

## Related code

- `Makefile:28,33,72,75` each select one test with `--exact`. Cargo exits 0 when the name matches nothing.
- `crates/urd/tests/holders.rs:280–615`: the twenty-restart scenario and its inverted copy, which reads a timeout panic's text. `common/mod.rs:32` `until_within` exists only for it.
- `crates/urd/src/holders.rs:87–118,178–214`: adoption lists a holder as running, then drains it. The directory is removed before the exit is announced. `cfg!(ur_skip_adoption)` returns before the scan, but rows from SQLite still appear.
- `crates/urd/tests/daemon.rs:210` already checks that a daemon replaces a killed daemon's socket. Keep it.
- `crates/ur-hold/tests/holder.rs:215` reads every offset, but only after the exit and with a follower attached throughout.
- `crates/ur/tests/upgrade.rs` and `upgrade/install.rs`: three replacements, marker and tick history over `Subscribe`, then a `SIGKILL` relaunch in the same scenario.

## Steps

1. Run `make test-skip-adoption` as it is. Done at `09e2ec7`: passed, the scenario hung as required.
2. Add `scripts/test-named.sh '<cargo test options>' <test>...`. It lists the ignored tests with those options, fails if any name is missing, then runs exactly those tests, one at a time. Nothing runs before every name is found, so a missing name can't reach an install. Use it in all four targets. Do this before any rename.
3. `crates/urd/tests/holders.rs`:
   - `replacement_urd_adopts_a_live_and_an_exited_holder`: start two, stop `urd`, send one `exit 3`, start a new `urd`. Both are in the first watch response with their original PIDs and build. The ended one may say running there; its exit must then follow on that watch. Send `exit 7` to the survivor and require code 7 on that watch. No directories remain.
   - `lists_a_ticker_it_did_not_start(urd)`: start a ticker with `Starter` before any daemon exists, start `urd`, take the first snapshot, confirm through `Holder::status` that the ticker is running, and return whether it was listed. The ordinary test requires true. The ignored test requires true from the ordinary build and false from the skipping build.
   - Delete the scenario, `Random`, `Tracked`, `until_within` and their helpers. Leave the SQL assertions in the other tests for Task 3.
   - The old scenario is the only check that `urd` removes drained segments, which we keep. Use 64-byte segments in the replacement test and wait for the survivor's `out-0` to go before the replacement.
4. `crates/ur-hold/tests/holder.rs`: read the first tick, save the position, drop the follower, write a marker longer than a segment, wait for all of it in the segment files, then follow from the saved position and read it exactly.
5. `crates/ur/tests/upgrade.rs`: a first install with two tickers, one replacement, the original processes checked alive before any input, then the watch, `exit 7` on one, Stop on the other, and a fresh holder from the new build. `launchd_restarts_a_killed_urd` is a separate test with its own install; `make test-upgrade` names both. The `setsid` control expects the first scenario to report its originals dead. Remove `UR_SEED_RUSTFLAGS`: the control covers it.
6. Update `AGENTS.md` for the changed `make` targets. `docs/roadmap.md` is a record; leave it.

## Checks

- Each target with its test renamed, in a scratch copy where the installed tests panic before touching anything.
- Each gate test against a build with the behavior removed, in the scratch copy with its own Cargo target directory.
- The installed scenarios' logic, in the scratch copy, against a stand-in for `install.rs` that starts debug daemons in private roots and replaces them, with and without `setsid`. This doesn't replace the live runs, which need the user's permission.
- `make lint`, `make test`, `make test-skip-adoption`, `make test-client-window` and `make test-load` on the final tree.
