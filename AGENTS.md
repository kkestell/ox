# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## Checks

- `make lint`: formatting and the compiler and Clippy lints from the workspace `Cargo.toml`, with warnings as errors. Also checks `ur-protocol`, `ur-hold`, and `urd` for Linux. Run `rustup target add x86_64-unknown-linux-gnu` once before linting.
- `make test`: the workspace tests.
- `make test-client-window`: opens a real window in a macOS GUI session. Uses debug binaries and throwaway roots, prints screenshot paths for inspection, and does not install a login item.
- `make test-upgrade` and `make test-skip-setsid`: run one at a time, with permission, on a real macOS desktop with the signing identity in the login keychain and no user holders. Both replace `~/Applications/Ur.app` and its login agent, use private test roots and restore an ordinary build afterward. The first checks that running holders survive an upgrade and that launchd restarts a killed `urd`. The second checks that launchd ends holders that skip `setsid`. If interrupted, unset `UR_STATE_DIR` and `UR_DATA_DIR` and run the printed recovery command, which also ends the test's holders.
- `make format`: rewrites the code in the style `make lint` checks.
- `make test-load`: the test executables, four suites per core at once, for 20 rounds on busy cores. One failure fails it.
- `make test-skip-adoption`: starts a ticker without `urd`, then checks that an ordinary `urd` lists it and one that skips adoption doesn't. It passes before any change to `urd`'s adoption or to `crates/urd/tests/holders.rs` is done.

Both `make lint` and `make test` pass before a change is done.

## Verification

- A change is done when its result is checked, not when its tests pass: read the code and tests, run them, and check the behavior where it runs.
- Every gate item has a test that fails when the behavior is removed. Show it by removing the behavior and running the test.
- Tests check mechanisms and order, not elapsed time. A deadline only catches a hang, is at least 10 s, and its failure says the test hung. A timer is tested with a short duration passed in by the test, asserting only that it did not fire early.
- `make test-load` passes before any change to tests is done. A test that fails and then passes on a rerun is fixed or deleted.
- A live test starts with no process or state left from an earlier build.
- A report states what was not checked.
