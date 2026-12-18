# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## Workflow

- Work directly by default. For copy, styling, straightforward behavior changes and fixes with a known cause, edit the code, read the diff, run the required checks and commit. No child sessions, plans, work logs or review documents.
- Use staged work (Plan, Work, Review) only for substantial changes with an unresolved design decision or when the user requests it. Keep stage records outside the repository in Ox's records directory.
- A defect whose cause is unknown starts at Fix. One Fix session reproduces the defect, finds its cause, fixes it there, and writes a work log in Ox's records directory that names the cause and the evidence for it. A Review session then reviews the fix in `@` against that work log, and the fix is committed. When the session cannot establish a cause, it reports what its runs showed and changes nothing.
- For staged work, the coordinator starts each stage directly as a fresh child with `dir` set to the task workspace's absolute path and `worktree: false`. Plan, Work, Fix and Review are siblings. Each stage reports to the coordinator, who decides when to start the next.
- For staged work, the coordinator reads any plan before implementation, reviews the full diff against the stage records, runs every required check itself and commits the verified result.
- Each stage session runs with this harness, model, and effort:

  | Stage           | Harness  | Model                  | Effort |
  | --------------- | -------- | ---------------------- | ------ |
  | Plan, Work, Fix | `pi`     | `openai/gpt-6.3-astra` | `high` |
  | Review          | `claude` | `claude-opus-5-5`      | `high` |

- A plan or review of a change to the window starts by reading the `gpui-kit` and `gpui-kit-design-guides` skills.
- If a required check cannot run, report it to the user and stop before starting the next task.

## Task workspaces

Use `jj` for version control. Watchman snapshots edits to the working copy (`@`). Use `jj diff` to review changes against its parent (`@-`).

1. From the main workspace, the coordinator creates one sibling directory per task from the last integrated checkpoint: `jj workspace add -r @- ../ur-<task>`. Run `jj st` in it. All stages of that task share this directory. Independent tasks get separate workspaces.
2. Stages leave their changes in `@` for the next stage. The coordinator checks `jj st` and `jj diff` in the task workspace, resolves any conflicts, verifies the result and runs `jj commit -m "<imperative summary>"`. Record the change ID of `@-` from `jj log`.
3. From a clean main workspace, use `jj new <change-id>` to advance to a direct successor, or `jj new <change-id-a> <change-id-b>` to combine independent checkpoints. Resolve conflicts in the files, confirm with `jj st` and run the required checks on the combined result before `jj commit -m "Merge <a> and <b>"`.
4. Once the result is integrated and all stage sessions are finished, confirm the task workspace is clean and run `jj workspace remove <name>` from the main workspace. Push only at the user's request.

## Scope

- Build all of what the task asks and nothing beyond it. If the task has a work log, list follow-up work there.
- Within the task, choose the design that leaves the code simplest, judged by the code that results and not by the size of the diff. That includes reshaping or deleting existing code the change builds on. Code the change does not build on stays as it is.
- Add a function, type, trait, parameter, option, or log line only when this change uses it. Code with one caller stays inline.
- Handle the requested behavior and failures that can affect it in normal use. Propagate other failures with `?` or panic. Don't expand the task to cover speculative edge cases.
- Until Ur is ready for real use, saved data has no value. A change to the `ur.db` schema or the handoff format bumps its version with no migration or handling for older data, and the old `ur.db` is deleted.
- Validate input only at the trust boundaries below. Everything past them is valid.
- Update a comment or document when the change alters a fact it states. Write a new one only when the task asks for it.
- Before finishing, read the full diff and delete every line the task does not need.

## Trust boundaries

- Untrusted: lines read from the `urd` socket, which any process of the user's, from any build, can send; holder directories on disk, which may come from another build, an older format, or a crash; the schema version of `ur.db` and the format number of each handoff row, which another build may have written; harness process output; `UR_STATE_DIR` and `UR_DATA_DIR`.
- Trusted: a `Hello` or `Request` returned by `read_message` after the handshake's protocol check; holder metadata returned by `ur-hold`'s `layout` readers; rows of `ur.db` under the schema version and handoff format this build writes; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

## Checks

- `make lint`: formatting and the compiler and Clippy lints from the workspace `Cargo.toml`, with warnings as errors. Also checks `ur-protocol`, `ur-harness`, `ur-pi`, `ur-hold`, and `urd` for Linux. Run `rustup target add x86_64-unknown-linux-gnu` once before linting. Required for every change.
- `make test`: the workspace tests. Required for every change.
- `make test-pi`: runs an installed Pi against a loopback provider in a fresh home, with no credentials: a file read, a streamed answer, an interrupt, and a follow-up. Needs Pi and Node on the `PATH`. Required for every change to the Pi adapter, the session rules, or the code that connects them.
- `make test-client-window`: opens a real window in a macOS GUI session. Uses debug binaries and throwaway roots, prints screenshot paths, and does not install a login item. The session that runs it opens every screenshot. Required for every change to the window or to the streams it reads.
- `make test-skip-adoption`: starts a ticker without `urd`, then checks that an ordinary `urd` lists it and one that skips adoption doesn't. Required for every change to `urd`'s adoption or to `crates/urd/tests/holders.rs`.
- `make test-upgrade`, `make test-skip-setsid` and `make test-pi-upgrade`: run one at a time, with permission, on a real macOS desktop with the signing identity in the login keychain and no user holders. Each replaces `~/Applications/Ur.app` and its login agent, uses private test roots and restores an ordinary build afterward. The first checks that running holders survive an upgrade and that launchd restarts a killed `urd`. The second checks that launchd ends holders that skip `setsid`. The third also needs Pi and Node on the `PATH`. It gives the login agent an isolated Pi and loopback provider, and checks that two Pi sessions, one mid-answer, survive an upgrade and continue on the new build. If interrupted, unset `UR_STATE_DIR` and `UR_DATA_DIR` and run the printed recovery command, which also ends the test's holders. Run when the task requires them.
- `make format`: rewrites the code in the style `make lint` checks.

Each required check passes on the code that is committed.

## Verification

- Test what a user or caller can rely on. Assert order only when changing it would break that promise. A refactor that preserves behavior should leave the tests passing.
- When fixing unreliable tests, identify how a correct build can fail or a broken one can pass. Fix that assumption in the existing test. Leave reliable coverage alone and delete duplicates.
- Use the simplest check that catches the failure. Don't change production interfaces or build a test harness to observe internal steps. If a test needs either, reconsider what it should prove.
- Use real resources only to verify properties that depend on those resources. Isolate them, wait for observable events and clean up on success and failure.
- A test's verdict must not depend on scheduling, machine speed or incidental event ordering. Deadlines detect hangs only.
- Production code has no test-specific behavior.
- One run must suffice. Repetition, retries and load testing do not establish correctness.
- Verify the result in its intended environment. Report what was not checked.
