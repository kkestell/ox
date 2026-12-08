# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in Ox.app, a native app
for Mac and iPhone, and in a web client. `oxd`, the Go daemon, drives the
harnesses; Ox.app is its SwiftUI client, and the web client in `cmd/ox/web`,
which `ox` serves and relays to `oxd`, rebuilds Ox.app's UI in the browser.
[`cmd/ox/web/AGENTS.md`](cmd/ox/web/AGENTS.md) holds its rules. Optimize for
learning and code that is cheap to change.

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
- Ox.app's decisions live in OxKit, where unit tests reach them. Its views lay
  out and render.
- A fact inferred from a harness's tool calls or hooks names the event that
  clears it.
- One name per setting or field across configuration, protocol, store, Go, and
  Ox.app: the protocol's, such as `permission_mode`.
- Files live under `internal/paths`'s XDG directories. `oxd` errors are
  lowercase with no trailing period. Log lines name the session by ID.

## Tests

- Test each behavior a change adds or fixes at the cheapest layer that observes
  it, through public interfaces. Keep setup simple; no elaborate mocks.
- Live tests (`make test-live`) drive real Claude Code with Haiku, Ur with
  DeepSeek via `OPENROUTER_API_KEY` in `.env`, and Pi with Haiku. They assert
  on what Ox did, never on what the model wrote or chose.
- A test fails only when the behavior is broken. Each step waits for the event
  it needs; a deadline only bounds a wait for an event that comes on its own.
- A new feature or a change to a feature adds no UI test. Ox.app gets a UI
  test for a nontrivial regression, or for behavior whose implementation is
  complex or brittle, such as transcript scrolling and following. A change to
  how Ox.app looks is checked with screenshots. A change that alters a behavior
  a UI test covers updates that test.
- A UI test of behavior both platforms share runs on the iPhone. A Mac UI test
  covers behavior specific to AppKit, such as its scrolling.
- An agent sees a nontrivial change to Ox.app work before calling it done: it
  runs `make run-dev`, drives the change in the iPhone Simulator and on the
  Mac, and takes screenshots. It asks the user before any step that takes the
  pointer or keyboard.
- The web client's behavior is covered by Playwright specs. Each web feature or
  fix adds or updates specs, and pure modules get Node unit tests. A change to
  the web client runs `make test-web` and the specs that cover what it touches
  with `make test-web-e2e ONLY=...`.
- An agent runs the tests a change can break. A change limited to Go or OxKit
  runs `make test-go` or `make test-kit` and no UI tests. A change to Ox.app
  runs the iPhone UI tests that cover what it touches with
  `make test-ios-ui ONLY=<Class or Class/test>`. A change specific to the Mac
  also runs `make test-mac-ui ONLY=...`, after the agent asks the user, since a
  Mac run takes over the screen, pointer, and keyboard and waits for any other
  Mac run. A test runs once.
- A failing UI test gets one rerun. When the rerun passes, the test is flaky:
  the agent stops and reports it with the failing run's result bundle. A flaky
  test is fixed or deleted, never rerun until it passes.
- The UI tests workflow runs every UI test on GitHub, outside the merge gate,
  for each push to `main` and each pull request that changes Ox.app. A failure
  on `main` becomes a `bug` issue.
- When something you cannot change blocks a check, stop and ask the user, with
  the command and its error.

## Pull requests

- Work lands as a pull request unless the user asks otherwise.
- A pull request that changes Ox.app carries screenshots of the change on the
  Mac and in the iPhone Simulator, uploaded with `gh pr create --attach` or
  `gh pr edit --attach`.

## Docs

Code describes the implementation, and Git records history. Comments explain
only non-obvious reasons. Each fact lives in one document, and others link to
it:

- `README.md`: what Ox is, links to user guides, and development commands.
- `AGENTS.md`: instructions for every agent.
- `docs/index.md` and `docs/*.md`: user documentation (guides, references, and
  explanations), including `docs/configuration.md` and `docs/storage.md`.
- `docs/dev/architecture.md`: components, boundaries, state owners,
  cross-component rules.
- `docs/dev/protocol.md`: the messages, methods, updates, and errors `oxd`
  serves.
- `docs/dev/shell-rules.md`: Auto's shell rules in `internal/autocheck`.
- `docs/dev/harnesses/`: observed Claude Code and Pi behavior.
- `docs/dev/documentation.md`: Diátaxis doc rules and screenshot regeneration.

Edit a document only when the change alters a fact it owns. Write
declaratively, as if the right way were known from the start. `make format-docs`
formats `docs/`; the pre-commit hook refuses unformatted documents. Planned
work and defects live in GitHub issues labeled `enhancement` and `bug`.
