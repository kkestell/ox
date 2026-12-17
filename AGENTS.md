# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## Scope

- Make the smallest change that does what was asked. Leave surrounding code as it is.
- Add docs, comments, error handling, logging, options, and refactors only when the task asks for them.
- Add a function, type, trait, or parameter only when this change needs it. Code with one caller stays inline.
- Validate input only at the trust boundaries below. Everything past them is valid.
- A plan lists the files to change and what changes in each. Anything beyond the request goes in a separate list for the user to approve.
- Before finishing, read the full diff and delete every line the task does not need.

## Trust boundaries

- Untrusted: lines read from the `urd` socket, which any process of the user's, from any build, can send; holder directories on disk, which may come from another build, an older format, or a crash; harness process output; `UR_STATE_DIR` and `UR_DATA_DIR`.
- Trusted: a `Hello` or `Request` returned by `read_message` after the handshake's protocol check; holder metadata returned by `ur-hold`'s `layout` readers; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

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
- Every gate item has a test that asserts the behavior itself, so the test fails if the behavior is missing.
- Tests check mechanisms and order, not elapsed time. A deadline only catches a hang, is at least 10 s, and its failure says the test hung. A timer is tested with a short duration passed in by the test, asserting only that it did not fire early.
- An existing test changes only when the behavior it checks changes on purpose. When a test contradicts the task, stop and report the conflict.
- Code behaves the same whether or not a test is running, and handles inputs beyond the ones the tests use.
- `make test-load` passes before any change to tests is done. A test that fails and then passes on a rerun is fixed or deleted.
- A live test starts with no process or state left from an earlier build.
- A report states what was not checked.
