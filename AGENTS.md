# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## Task workspaces

Use `jj` for version control. Watchman snapshots edits to the working copy (`@`). Use `jj diff` to review changes against its parent (`@-`).

1. From the main workspace, create one sibling directory per task from the last integrated checkpoint: `jj workspace add -r @- ../ur-<task>`. Run `jj st` in it. Independent tasks get separate workspaces.
2. Check `jj st` and `jj diff` in the task workspace, resolve any conflicts, verify the result and run `jj commit -m "<imperative summary>"`. Record the change ID of `@-` from `jj log`.
3. From a clean main workspace, use `jj new <change-id>` to advance to a direct successor, or `jj new <change-id-a> <change-id-b>` to combine independent checkpoints. Resolve conflicts in the files, confirm with `jj st` and run the required checks on the combined result before `jj commit -m "Merge <a> and <b>"`.
4. Once the result is integrated, confirm the task workspace is clean and run `jj workspace remove <name>` from the main workspace. Push only at the user's request.

## Scope

- Build all of what the task asks and nothing beyond it.
- Within the task, choose the design that leaves the code simplest, judged by the code that results and not by the size of the diff. That includes reshaping or deleting existing code the change builds on. Code the change does not build on stays as it is.
- Add a function, type, trait, parameter, option, or log line only when this change uses it. Code with one caller stays inline.
- Handle the requested behavior and failures that can affect it in normal use. Propagate other failures with `?` or panic. Don't expand the task to cover speculative edge cases.
- Until Ur is ready for real use, saved data has no value. A change to the `ur.db` schema bumps its version with no migration or handling for older data, and the old `ur.db` is deleted, with the `pi/sessions` and `claude/projects` directories beside it, whose files are named by session ID.
- Validate input only at the trust boundaries below. Everything past them is valid.
- Update a comment or document when the change alters a fact it states. Write a new one only when the task asks for it.
- Before finishing, read the full diff and delete every line the task does not need.

## Trust boundaries

- Untrusted: lines read from the `urd` socket, which any process of the user's, from any build, can send; the schema version of `ur.db`, which another build may have written; harness process output; `~/.config/ur/config.json`; `UR_STATE_DIR` and `UR_DATA_DIR`.
- Trusted: a `Hello` or `Request` returned by `read_message` after the handshake's protocol check; rows of `ur.db` under the schema version this build writes; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

## Checks

Every commit that changes code, tests, build files or data the build reads passes `make lint` and `make test`. A commit that only changes documentation runs no checks. `make format` fixes formatting. Lint needs `rustup target add x86_64-unknown-linux-gnu` once.

Also run, when the change touches:

- The ACP adapter or session rules: `make test-goose`. Needs Goose.
- The Pi adapter or session rules: `make test-pi`. Needs Pi and Node.
- The Claude adapter or session rules: `make test-claude`. Needs Claude Code. If `claude` on the path needs your home directory, set `CLAUDE` to the executable it runs.
- The window or the streams it reads: `make test-client-window`. Needs a GUI session.
- Agent processes, `ur.db` or installation: `make test-upgrade` and `make test-goose-upgrade`, one at a time. They replace `~/Applications/Ur.app` and need the signing identity; the Goose one also needs Goose. If one is interrupted, unset `UR_STATE_DIR` and `UR_DATA_DIR` and run the recovery command it prints.

## Verification

- Test what callers rely on, with the simplest check that catches the failure. No test-only behavior or interfaces in production code.
- A verdict must not depend on timing or scheduling. Deadlines only detect hangs. One run must suffice.
- Use real resources only for properties that depend on them. Isolate them and clean up.
- Fix a flaky test by correcting its false assumption, never by retrying.
- Verify in the intended environment and report what you didn't check.
