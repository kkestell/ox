# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in Ox.app, a native app
for Mac and iPhone. `oxd`, the Go daemon, drives the harnesses; Ox.app is its
SwiftUI client. Optimize for learning and code that is cheap to change.

Read more only when the task needs it:

- [`docs/architecture.md`](docs/architecture.md): packages, state owners, lock
  order.
- [`docs/functional-requirements.md`](docs/functional-requirements.md): the
  behavior users rely on.
- [`docs/protocol.md`](docs/protocol.md) and
  [`docs/harnesses/`](docs/harnesses/): the interface `oxd` serves, and how
  Claude Code and Pi behave.
- [`agents/workflow.md`](agents/workflow.md): how a change moves
  from plan to merged pull request. A top-level agent reads it before starting
  a change.

## Running

`make dev` runs Ox in the foreground with disposable state; start it in the
background and reload changes with `make restart`. The `Makefile` lists every
other target.

## Code

- Write the simplest coherent design for the whole requested behavior, judged
  by the code that results, not the size of the diff.
- Handle normal use and concrete failures. Build no fallbacks, retries,
  recovery, compatibility layers, or abstractions that no current requirement
  needs. Fail clearly on what is unsupported.
- Make illegal states unrepresentable: fields valid only together, or only in
  one state, live in one value that exists only while they are valid. In
  Swift, that is an enum case with associated values.
- Give each fact one source and derive the rest. Decide each rule in one place,
  the owner of the state, and have callers take its answer.
- Check input once at the boundary, into a type that holds only valid values.
- A session's state is owned by its goroutine; other code posts an operation to
  it. A response is queued by the owner of the state it reports. A harness's
  goroutines only read its process, fire timers, and do its turn's I/O, and
  report through `Events`.
- A request carries only what the user changed, and `oxd` applies it to the
  current state.
- `internal/agent` changes only for what a real harness needs. Harness payloads
  pass through the server untouched. Session updates have one type,
  `agent.Update`.
- A fact inferred from a harness's tool calls or hooks names the event that
  clears it.
- One name per setting or field across configuration, protocol, store, Go, and
  Ox.app: the protocol's, such as `permission_mode`.
- Files live under `internal/paths`'s XDG directories. `oxd` errors are
  lowercase with no trailing period. Log lines name the session by ID.

## Defects

A defect is behavior a user reaches in normal use, as
`docs/functional-requirements.md` describes it, and would report as broken; or
a failure that loses work, lets anyone but the user reach Ox, or leaves a
session unusable until restart. Fix it at its cause: a race that leaves an
impossible state is fixed by changing who owns the state, not by handling the
interleaving. Fix every defect a change introduces or worsens in that change.
Record one that predates the change as a GitHub issue labeled `bug`.

## Tests

- Test each behavior a change adds or fixes at the cheapest layer that observes
  it, through public interfaces. Keep setup simple; no elaborate mocks.
- Live tests (`make live`) drive real Claude Code with Haiku, Ur with DeepSeek
  via `OPENROUTER_API_KEY` in `.env`, and Pi with Haiku. They assert on what Ox
  did, never on what the model wrote or chose.
- A test fails only when the behavior is broken. Each step waits for the event
  it needs; a deadline only bounds a wait for an event that comes on its own.
  A stand-in process that handles signals is a Node or Go program.
- Run every check that can observe the change, after the last edit: `make test`
  for Go and the dev runner; `make live` when it changes how Ox drives a real
  harness; `make mac-test` for shared app logic; `make ios` for iPhone
  behavior; the change's new and modified UI tests; and a screenshot of Ox.app
  when it changes what the app shows.
  [`/ox-dev-work`](.claude/skills/ox-dev-work/SKILL.md#run-the-checks) says
  how to run them.
- A change to Ox.app's UI adds or updates the Mac and iPhone UI tests that
  cover it. The Mac UI tests run only in CI, through the Mac UI tests
  workflow; agents never run `make mac-ui`. Run only the new and modified
  iPhone UI tests, with `apple/iOS/test.py <testName>`, never the whole suite,
  and never while another session's UI tests run. When they fail, revise the
  change or the tests and run them again, at most twice. A test that still
  fails after the second revision is skipped with `XCTSkip`, naming the `bug`
  issue that records the failure, and the change goes on. Before finishing,
  delete each simulator you created, by the UDID `xcrun simctl create`
  returned, and leave every other simulator alone.
- When something you cannot change blocks a check, stop and ask the user, with
  the command and its error.

## Docs

Code describes the implementation, and Git records history. Comments explain
only non-obvious reasons. Each fact lives in one document, and others link to
it:

- `README.md`: what Ox is, how to run and develop it, where its files live.
- `AGENTS.md`: instructions for every agent.
- `agents/workflow.md`: how a change moves from plan to merge, for the agents
  running it.
- `docs/architecture.md`: components, boundaries, state owners, cross-component
  rules.
- `docs/protocol.md`: the messages, methods, updates, and errors `oxd` serves.
- `docs/configuration.md`: the configuration file and its startup checks.
- `docs/orchestration.md`: running several sessions on one goal.
- `docs/shell-rules.md`: Auto's shell rules in `internal/autocheck`.
- `docs/harnesses/`: observed Claude Code and Pi behavior.
- `docs/functional-requirements.md`: what the user sees and relies on, in the
  words they would use to report it broken. The user owns it: it changes only
  with text the user approved.

Edit a document only when the change alters a fact it owns. Write
declaratively, as if the right way were known from the start. `make docs`
formats `docs/`; the pre-commit hook refuses unformatted documents. Planned
work and defects live in GitHub issues labeled `enhancement` and `bug`.
