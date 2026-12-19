# Ox

Optimize for learning and code that is cheap to change. See the
[overview](README.md) for what Ox does and the
[architecture](docs/dev/architecture.md) for its boundaries.

## Source layout

- `cmd/oxd`: the daemon. `apple/`: the Mac and iPhone apps.
- `cmd/ox-mcp`: connects a harness's MCP client to `oxd`. `cmd/autoeval`:
  measures Auto's shell-command checks.
- `internal/server`: sessions, workspaces, protocol methods, and MCP tools.
- `internal/agent`: the harness interface, implemented by `internal/claude`,
  `internal/pi`, `internal/agy`, and the test harness `internal/fake`.
- `internal/acp`: the Agent Client Protocol client that ACP harnesses such as
  `internal/agy` build on.
- `internal/store`: the SQLite store. `internal/paths`: where files live.
- `skills/`: the skills `make install-skills` installs. `docs/dev/`: developer
  docs.

## Working with the user

- An agent never views or inspects an image, including a screenshot, unless
  the user explicitly asks it to. The user looks at the UI and describes what
  is wrong. Capturing images for the user, the documentation, or a pull
  request does not authorize viewing them.
- Ask the user for help when that is the best way to solve a problem, including
  to verify the UI. The user may decline. Continue with nonvisual checks and
  report what remains unverified.

## Code

- Nontrivial changes to `oxd` get a plan the user approves before the work and
  a review of the diff after it. Make trivial changes directly.
- Keep the change proportional to the task. Before adding a tool, process, or
  test harness, name the requirement that existing code or a direct check
  cannot satisfy. If there is none, leave it out.
- Write the simplest coherent design for the whole requested behavior, judged
  by the code that results, not the size of the diff.
- Handle normal use and concrete failures. Build no fallbacks, retries,
  recovery, compatibility layers, or abstractions that no current requirement
  needs. Fail clearly on what is unsupported.
- Make illegal states unrepresentable: fields valid only together, or only in
  one state, live in one value that exists only while they are valid.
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
- One name per setting or field across configuration, protocol, store, and
  code: the protocol's, such as `permission_mode`.
- Files live under `internal/paths`'s XDG directories. `oxd` errors are
  lowercase with no trailing period. Log lines name the session by ID.
- An agent never answers a dialog on the user's Mac that it did not raise, such
  as a Keychain or permission prompt. It stops and asks the user.

## Tests

- Test each behavior a change adds or fixes at the cheapest layer that observes
  it, through public interfaces. Keep setup simple; no elaborate mocks.
- [Live tests](CONTRIBUTING.md#validate-a-change) (`make test-live`) assert on
  what Ox did, never on what the model wrote or chose.
- A test fails only when the behavior is broken. Each step waits for the event
  it needs; a deadline only bounds a wait for an event that comes on its own.
- An agent runs the tests a change can break: `make test-go` for Go. Each check
  runs a test once; rerunning a failing test to get a pass is never a fix.
- When something you cannot change blocks a check, stop and ask the user, with
  the command and its error.

## Commits

- Work lands as commits on `main`; there are no pull requests or other
  long-lived branches. CI on every push to `main` does not replace the local
  checks under Tests: run them before pushing.
- Tag only a versioned release the user requests, with the version they
  choose. Follow [Commits and releases](CONTRIBUTING.md#commits-and-releases).

## Docs

Code describes the implementation, and Git records history. Comments explain
only non-obvious reasons. Each fact lives in one document, and others link to
it. `README.md` owns what Ox is, `CONTRIBUTING.md` the development commands,
and `AGENTS.md` the instructions for every agent. Each document in `docs/` opens with
frontmatter: `covers` states what the document is about, and `does_not_belong`
lists what stays out of it, naming where each kind of content goes when it has a
home. Read a document's frontmatter before adding to it, and add nothing it
lists.

Edit a document only when the change alters a fact it owns. Write
declaratively, as if the right way were known from the start. `make format-docs`
formats `docs/`; the pre-commit hook refuses unformatted documents. Planned
work and defects live in GitHub issues labeled `enhancement` and `bug`.
