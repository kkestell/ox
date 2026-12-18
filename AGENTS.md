# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## Workflow

Follow [Milestone 2](docs/roadmap-2.md) through task 5, complete [Deterministic execution](docs/roadmap-determinism.md), then resume Milestone 2 at task 6. Both roadmaps' decisions are requirements for every change.

For [Deterministic execution](docs/roadmap-determinism.md#workflow) only, its workflow replaces `/ox-task` and the Review row below. Commit each of the three tasks after Plan, Work and verification. Defer all code review to one final phase with four fresh reviewers. The usual checks and permission rules apply.

- A change that adds or alters behavior is planned with `/ox-plan`, built with `/ox-work`, and reviewed with `/ox-review`, each in its own child session, and then committed. `/ox-task` runs that cycle. One roadmap task is one `/ox-task`, starting at Plan unless the roadmap names another stage for the task.
- A defect whose cause is unknown starts at Fix. One Fix session reproduces the defect, finds its cause, fixes it there, and writes a work log in Ox's records directory that names the cause and the evidence for it. `/ox-review` then reviews the staged fix against that work log in its own child session, and the fix is committed. When the session cannot establish a cause, it reports what its runs showed and changes nothing.
- The session that runs the cycle starts the stages, runs the checks, and commits. The stage sessions write the plans, code, tests, work logs, and reviews.
- Before committing, the session that runs the cycle runs every check the change requires itself and reads the staged diff against the stage reports.
- Each stage session runs with this harness, model, and effort:

  | Stage           | Harness  | Model                  | Effort |
  | --------------- | -------- | ---------------------- | ------ |
  | Plan, Work, Fix | `pi`     | `openai/gpt-6.3-astra` | `high` |
  | Review          | `claude` | `claude-opus-5-5`      | `high` |

- A plan or review of a change to the window starts by reading the `gpui-kit` and `gpui-kit-design-guides` skills.
- Tasks run one at a time, in the roadmap's order. A task is done when it is committed and every check it requires has run and passed. A check that cannot run is reported to the user, and the next task waits.

## Scope

- Build all of what the task asks and nothing beyond it. Work the task does not ask for is left out and listed as follow-up work in the work log.
- Within the task, choose the design that leaves the code simplest, judged by the code that results and not by the size of the diff. That includes reshaping or deleting existing code the change builds on. Code the change does not build on stays as it is.
- Add a function, type, trait, parameter, option, or log line only when this change uses it. Code with one caller stays inline.
- Handle the cases the task names and the cases a user can trigger in normal use. A case that needs precise timing or an unlikely sequence of events gets no code: its failure propagates with `?` or panics, with no retries, fallbacks, recovery, or guards.
- Validate input only at the trust boundaries below. Everything past them is valid.
- Update a comment or document when the change alters a fact it states. Write a new one only when the task asks for it.
- Before finishing, read the full diff and delete every line the task does not need.

## Trust boundaries

- Untrusted: lines read from the `urd` socket, which any process of the user's, from any build, can send; holder directories on disk, which may come from another build, an older format, or a crash; the schema version of `ur.db` and the format number of each handoff row, which another build may have written; harness process output; `UR_STATE_DIR` and `UR_DATA_DIR`.
- Trusted: a `Hello` or `Request` returned by `read_message` after the handshake's protocol check; holder metadata returned by `ur-hold`'s `layout` readers; rows of `ur.db` under the schema version and handoff format this build writes; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

## Checks

- `make lint`: formatting and the compiler and Clippy lints from the workspace `Cargo.toml`, with warnings as errors. Also checks `ur-protocol`, `ur-hold`, and `urd` for Linux. Run `rustup target add x86_64-unknown-linux-gnu` once before linting. Required for every change.
- `make test`: the workspace tests. Required for every change.
- `make test-pi`: runs an installed Pi against a loopback provider in a fresh home, with no credentials: a file read, a streamed answer, an interrupt, and a follow-up. Needs Pi and Node on the `PATH`. Required for every change to the Pi adapter, the session rules, or the code that connects them.
- `make test-client-window`: opens a real window in a macOS GUI session. Uses debug binaries and throwaway roots, prints screenshot paths, and does not install a login item. The session that runs it opens every screenshot. Required for every change to the window or to the streams it reads.
- `make test-skip-adoption`: starts a ticker without `urd`, then checks that an ordinary `urd` lists it and one that skips adoption doesn't. Required for every change to `urd`'s adoption or to `crates/urd/tests/holders.rs`.
- `make test-upgrade` and `make test-skip-setsid`: run one at a time, with permission, on a real macOS desktop with the signing identity in the login keychain and no user holders. Both replace `~/Applications/Ur.app` and its login agent, use private test roots and restore an ordinary build afterward. The first checks that running holders survive an upgrade and that launchd restarts a killed `urd`. The second checks that launchd ends holders that skip `setsid`. If interrupted, unset `UR_STATE_DIR` and `UR_DATA_DIR` and run the printed recovery command, which also ends the test's holders. Required when a roadmap gate names them.
- `make format`: rewrites the code in the style `make lint` checks.

Each required check passes on the code that is committed.

## Verification

- A change is done when its result is checked, not when its tests pass: read the code and tests, run them, and check the behavior where it runs.
- Every behavior in a task's gate has a test that asserts the behavior itself, so the test fails if the behavior is missing.
- Test decisions in the production code without running Ur. Supply events as values and assert state and ordered actions, including actions not taken. Try both orders of competing events and withhold each in turn. Assert timer requests and cancellations; deliver expiry by hand. Never use elapsed time to establish behavior.
- Replace an existing test with equivalent deterministic coverage in the same change, retaining every guarantee and any necessary boundary check. Otherwise change a test only when its behavior changes on purpose. When a test contradicts the task, stop and report the conflict.
- Code behaves the same whether or not a test is running, and handles inputs beyond the ones the tests use.
- One run must be trustworthy. Fix or replace a flaky test; a passing rerun is not evidence of a fix.
- Outside explicit environment checks, use a real process only to prove a kernel fact. Use one test per fact, isolate its children in their own process group and clean up on success or failure. A live test starts with no process or state left from an earlier build.
- Wait for the event that establishes readiness, never a sleep. A test deadline only catches a hang, is at least 10 s, and its failure says what hung.
- A report states what was not checked.
