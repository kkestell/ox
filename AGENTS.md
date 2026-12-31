# Ox

The project follows the [Microsoft Pragmatic Rust Guidelines](docs/rust/index.md).

## How it's used

Ox is an app for running coding agents. One person uses it all day in one browser tab on their own machine, with many agents at once in several projects.

## Two apps, one design

The native app in `apple/` and the web app in `web/` have the same features, layout order, wording and behavior. A change to what the user sees or does lands in both, or the agent tells the user why one goes without. Each app looks like its platform: use its standard controls, fonts, icons, colors and spacing, and never override a SwiftUI default to match the web.

## Features and other nontrivial work

Use the `ox-feature` skill, in `.ox/skills/ox-feature/SKILL.md`, to build a new feature or do any other nontrivial work, even if the user doesn't name it. Write no code until the user approves the plan. Once the fixes they choose from the code review are in, merge into `main` without asking, then ask whether to install.

## Task worktrees

Use Git for version control. The main checkout, `ox`, stays on `main`.

1. From the main checkout, create one sibling worktree per task, on its own branch: `git worktree add -b <task> ../ox-<task> main`. Move into it with `set_directory` before you change anything, so that the user can see the diff. Independent tasks get separate worktrees.
2. In the worktree, run `git add --all`, check `git status` and read the full `git diff --cached`. Delete every line the task does not need, verify the result and run `git commit -m "<imperative summary>"`.
3. If `main` has moved, run `git merge main` in the worktree, resolve conflicts in the files and run the required checks on the combined result. Then, from a clean main checkout, run `git merge --ff-only <task>`.
4. Once the result is integrated, run `git worktree remove ../ox-<task>` and `git branch -d <task>` from the main checkout.

## Installing

`make install-all`, run from the main checkout, installs the latest build on this Mac and the user's iPhone, and restarts `oxd` if it changed. Run it only when the user says to: the restart interrupts every session, yours included. It comes last, so when Ox continues your turn, the install is done. Don't run it again.

## Design rules

Enforce these, and every rule in this file, statically wherever possible: types, lint rules, the import graph, structural tests. A rule written only in prose is a request; a rule that fails `make lint` or `make test` is a guarantee. Never weaken a check to make a change pass; ask. Add the enforcement in the change that creates what it protects, with a test showing it rejects a violation, not before.

1. **Single responsibility.** Every crate, module, type, and function has one clear responsibility, a strong boundary, and a well-defined interface.
2. **Single ownership.** Each piece of mutable state has exactly one owner. Only that owner may change it.
3. **Safe concurrency.** Every permitted ordering of concurrent operations preserves the system's invariants. Waiting for one operation does not block independent work.
4. **Explicit identity.** Every request and result has an unambiguous target. That target's identity is fixed at origin and cannot transfer to a successor or replacement.
5. **Explicit lifetimes.** Every operation and resource has a defined lifetime and one owner responsible for ending it. Work may outlive its initiator only when its lifetime and ownership are independent of the initiator's.
6. **One source of truth.** Each fact has one authoritative source. Different views of the same fact cannot independently redefine it.
7. **Atomic decisions.** A decision takes effect only if its prerequisites still hold. Other operations can observe the whole change or none of it, never a partial change.
8. **No speculative handling.** Handle an edge case only if someone using Ox normally would run into it, and it is bad enough to justify the code. Being possible, reproducible in a test, or covered by a written requirement is not enough. This limits every other rule here, including rule 3. Design for planned features, but leave their code until then. Validation at trust boundaries is never speculative. For unexpected failures, fail the operation and log enough context to diagnose it rather than guessing how to recover.
9. **Local reasoning.** A reader can understand a module from its code and its dependencies' public contracts alone. No module relies on another's implementation details.
10. **Correct by construction.** The design rules out invalid states and transitions. Correctness does not depend on every caller remembering a check or a sequence of steps.
11. **Simplicity.** Choose the simplest design that satisfies the other rules, judged by the code that results and not by the size of the diff.
12. **Libraries before our own code.** When a high-quality, maintained third-party library does a job, use it instead of writing our own. Look for one before planning code for a protocol, a format or another solved problem, and name it in the plan.

## Trust boundaries

Validate input only at these boundaries. Everything past them is valid.

- Untrusted: lines read from the `oxd` socket, which any process of the user's can send; all that arrives on the port for devices, up to a device's proof that it is paired; harness process output; web pages and the answers of Brave, which searches the web; the output of the user's MCP servers; `SKILL.md` files; `OX_STATE_DIR` and `OX_DATA_DIR`.
- Trusted: a `Request` returned by `read_message`; rows of `ox.db`; `Paths`; arguments passed between functions in the workspace; files the running process wrote itself.

## Saved data

Saved data has value: sessions, sign-ins and settings survive every update. The user runs Ox on several computers, and each updates its own data after a pull and `make install`, so no change may need a step by hand. A change to the `ox.db` schema is a new entry at the end of `MIGRATIONS` in `crates/oxd/src/conversation/store.rs`, which `oxd` applies once as it starts, tried on a copy of a real database first. Past that, the code reads only the current format.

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

Start a review as a child session on Ox's own harness, on a model the user picks each time. Its message is in `.ox/skills/ox-feature/review.md`. Add no review instructions of your own. Show the user the report, and fix only what they choose.
