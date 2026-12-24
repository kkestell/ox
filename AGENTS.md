# Ur

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## How it's used

Ur is an app for running coding agents. One person uses it all day in one browser tab on their own machine, with many agents at once in several projects.

## Features and other nontrivial work

Use the `ur-feature` skill, in `.ur/skills/ur-feature/SKILL.md`, to build a new feature or do any other nontrivial work, even if the user doesn't name it. Write no code until the user approves the plan, and integrate nothing until they say so.

## Task workspaces

Use `jj` for version control. Watchman snapshots edits to the working copy (`@`). Use `jj diff` to review changes against its parent (`@-`).

1. From the main workspace, create one sibling directory per task from the last integrated checkpoint: `jj workspace add -r @- ../ur-<task>`. Run `jj st` in it. Independent tasks get separate workspaces.
2. Check `jj st` and read the full `jj diff` in the task workspace, delete every line the task does not need, resolve any conflicts, verify the result and run `jj commit -m "<imperative summary>"`. Record the change ID of `@-` from `jj log`.
3. From a clean main workspace, use `jj new <change-id>` to advance to a direct successor, or `jj new <change-id-a> <change-id-b>` to combine independent checkpoints. Resolve conflicts in the files, confirm with `jj st` and run the required checks on the combined result before `jj commit -m "Merge <a> and <b>"`.
4. Once the result is integrated, confirm the task workspace is clean and run `jj workspace remove <name>` from the main workspace.

## Design rules

Enforce these, and every rule in this file, statically wherever possible: types, lint rules, the import graph, structural tests. A rule written only in prose is a request; a rule that fails `make lint` or `make test` is a guarantee. Never weaken a check to make a change pass; ask. Add the enforcement in the change that creates what it protects, with a test showing it rejects a violation, not before.

1. **Single responsibility.** Every crate, module, type, and function has one clear responsibility, a strong boundary, and a well-defined interface.
2. **Single ownership.** Each piece of mutable state has exactly one owner. Only that owner may change it.
3. **Safe concurrency.** Every permitted ordering of concurrent operations preserves the system's invariants. Waiting for one operation does not block independent work.
4. **Explicit identity.** Every request and result has an unambiguous target. That target's identity is fixed at origin and cannot transfer to a successor or replacement.
5. **Explicit lifetimes.** Every operation and resource has a defined lifetime and one owner responsible for ending it. Work may outlive its initiator only when its lifetime and ownership are independent of the initiator's.
6. **One source of truth.** Each fact has one authoritative source. Different views of the same fact cannot independently redefine it.
7. **Atomic decisions.** A decision takes effect only if its prerequisites still hold. Other operations can observe the whole change or none of it, never a partial change.
8. **No speculative handling.** Handle an edge case only if someone using Ur normally would run into it, and it is bad enough to justify the code. Being possible, reproducible in a test, or covered by a written requirement is not enough. This limits every other rule here, including rule 3. Design for planned features, but leave their code until then. Validation at trust boundaries is never speculative. For unexpected failures, fail the operation and log enough context to diagnose it rather than guessing how to recover.
9. **Local reasoning.** A reader can understand a module from its code and its dependencies' public contracts alone. No module relies on another's implementation details.
10. **Correct by construction.** The design rules out invalid states and transitions. Correctness does not depend on every caller remembering a check or a sequence of steps.
11. **Simplicity.** Choose the simplest design that satisfies the other rules, judged by the code that results and not by the size of the diff.

## Trust boundaries

Validate input only at these boundaries. Everything past them is valid.

- Untrusted: lines read from the `urd` socket, which any process of the user's can send; all that arrives on the port for devices, up to a device's proof that it is paired; harness process output; web pages and the answers of Exa, which searches the web; `SKILL.md` files; `UR_STATE_DIR` and `UR_DATA_DIR`.
- Trusted: a `Request` returned by `read_message`; rows of `ur.db`; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

## Saved data

Until Ur is ready for real use, saved data has no value and nothing is backwards compatible. After a change to the `ur.db` schema, delete the old `ur.db`, with the `ur/sessions` and `claude/projects` directories beside it, whose files are named by session ID.

## Checks

Every commit that changes code, tests, build files or data the build reads passes `make lint` and `make test`. A commit that only changes documentation runs no checks. `make format` fixes formatting. Lint needs `rustup target add x86_64-unknown-linux-gnu` once.

Also run, when the change touches:

- The Claude adapter or session rules: `make test-claude`. Needs Claude Code.
- `apple/`, `scripts/apple/` or the protocol: `make test-apple`. Needs Xcode.
- The views of `apple/`: `make test-ios` and `make test-mac`. The Mac tests take over the pointer and keyboard, so ask first.

## Verification

- Test what callers rely on, with the simplest check that catches the failure. No test-only behavior or interfaces in production code.
- A verdict must not depend on timing or scheduling. Deadlines only detect hangs. One run must suffice.
- Use real resources only for properties that depend on them. Isolate them and clean up.
- Fix a flaky test by correcting its false assumption, never by retrying.
- Verify in the intended environment and report what you didn't check.

## Code reviews

Start a review as a child session on Ur's own harness, on a model the user picks each time. Begin its message with `[CODE_REVIEW]`, then give the change, what it does for the user in two or three plain sentences, and what the user decided along the way, including what they said not to bother with. Add no review instructions of your own. Show the user the report, and fix only what they choose.
