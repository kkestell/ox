# Ox

Optimize for learning and code that is cheap to change. See the
[overview](README.md) for what Ox does and the
[architecture](docs/dev/architecture.md) for its boundaries.

## Source layout

- `cmd/oxd`: the daemon. `cmd/ox`: the relay that serves the web client, whose
  source is in `cmd/ox/web/src` and Playwright tests in `cmd/ox/web/tests`.
- `cmd/ox-mcp`: connects a harness's MCP client to `oxd`. `cmd/autoeval`:
  measures Auto's shell-command checks.
- `internal/server`: sessions, workspaces, protocol methods, and MCP tools.
- `internal/agent`: the harness interface, implemented by `internal/claude`,
  `internal/pi`, `internal/agy`, and the test harness `internal/fake`.
- `internal/acp`: the Agent Client Protocol client that ACP harnesses such as
  `internal/agy` build on.
- `internal/store`: the SQLite store. `internal/paths`: where files live.
- `skills/`: the skills `make install-skills` installs. `docs/`: user guides.
  `docs/dev/`: developer docs.

## Working with the user

- An agent never views or inspects an image, including a screenshot, unless
  the user explicitly asks it to. The user looks at the UI and describes what
  is wrong. Capturing images for the user, the documentation, or a pull
  request does not authorize viewing them.
- Ask the user for help when that is the best way to solve a problem, including
  to verify the UI. The user may decline. Continue with nonvisual checks and
  report what remains unverified.

## Code

- Nontrivial changes to `oxd` require the full `/ox-plan`, `/ox-work`, and
  `/ox-review` cycle. Make trivial changes directly.
- Keep the change proportional to the task. Before adding a tool, process, or
  test harness, name the requirement that existing code or a direct check
  cannot satisfy. If there is none, leave it out.
- Write the simplest coherent design for the whole requested behavior, judged
  by the code that results, not the size of the diff.
- Handle normal use and concrete failures. Build no fallbacks, retries,
  recovery, compatibility layers, or abstractions that no current requirement
  needs. Fail clearly on what is unsupported.
- Make illegal states unrepresentable: fields valid only together, or only in
  one state, live in one value that exists only while they are valid. In
  TypeScript, that is a discriminated union.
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
  the web client: the protocol's, such as `permission_mode`.
- Files live under `internal/paths`'s XDG directories. `oxd` errors are
  lowercase with no trailing period. Log lines name the session by ID.
- An agent never answers a dialog on the user's Mac that it did not raise, such
  as a Keychain or permission prompt. It stops and asks the user.

## Web client

- The client is idiomatic React, built with web conventions. It imitates native
  behavior, such as sliding screens, only where a requirement asks.
- Its decisions live in plain modules and hooks, where unit tests reach them.
  Components take props and render.
- Every color, spacing, radius, type size and weight, border, shadow, and motion
  is a token in one tokens file, with light and dark values. Each kind is a
  small scale; a value between two steps takes the nearest step. A lint rule
  refuses raw colors and lengths outside the tokens file. Padding, margins,
  and gaps use only spacing tokens, zero, percentages, or automatic margins;
  the spacing rule permits only the explicit structural geometry it names.
  Never manufacture spacing from other tokens, redefine the scale locally,
  set spacing inline, or suppress the lint rule. Keep comparable margins,
  padding, and gaps even: count the container and row insets together and use
  the same spacing step for comparable rows unless the user asks otherwise.
  Hairline borders are allowed.
- Shared components serve every area. An area adds a component only when none
  fits.
- Icons come from Lucide. Markdown and syntax highlighting use established
  libraries.
- It runs in Safari on the iPhone, in a tab and as a Home Screen app, and
  reconnects cleanly when iOS resumes a suspended page. It respects safe-area
  insets. The browser owns the chat's movement with the on-screen keyboard in
  both Safari and the Home Screen app; `visualViewport` places only overlays
  and caps content height. It keeps inputs large enough that focusing one never
  zooms the page, and has a web app manifest for the Home Screen. Right-click
  and long press open the same menu.
- Usage and capabilities come from what the harness reports. Nothing is
  specific to Claude.
- Test scenes and replay fixtures stay out of the shipped client.
- A lasting decision about the client's structure, such as how it holds state
  or renders long lists, is recorded in `docs/dev/web-client.md` when it is
  made: the decision and its reason, in a sentence or two, never how a
  component carries it out.

## Tests

- Test each behavior a change adds or fixes at the cheapest layer that observes
  it, through public interfaces. Keep setup simple; no elaborate mocks.
- [Live tests](CONTRIBUTING.md#validate-a-change) (`make test-live`) assert on
  what Ox did, never on what the model wrote or chose.
- A test fails only when the behavior is broken. Each step waits for the event
  it needs; a deadline only bounds a wait for an event that comes on its own.
- The user checks how the web client looks, in both themes. `make screenshots`
  captures the client for them, never for a test. Show the user dark-mode
  captures unless they ask for light mode.
- Unit tests, with Vitest, cover the web client's modules and hooks that hold
  state and rules.
- Playwright tests cover every feature the user reaches: each interaction, and
  each state the interface can be in. They run headless, the desktop layout in
  Chromium and the phone layout in WebKit at phone size, against the real relay
  and Go server without a live model. Tests run in parallel, each with its own
  disposable scene seeded with only the data it needs.
- A Playwright test finds elements the way a user does: by role and accessible
  name, or by label. A test ID serves only an element with no name of its own.
  Tests never select by CSS class, DOM structure, or position.
- A Playwright test asserts what the user can perceive and do (what is shown,
  enabled, selected, focused, or open, and the URL) and what the client sends
  to `oxd`. It never asserts a color, size, offset, or style, and never the
  order of controls, except where order is the behavior, such as the sidebar's
  ordering rules. Each step waits through Playwright's retrying assertions.
- An agent drives a nontrivial change to the web client at desktop and phone
  widths and verifies behavior without viewing images. Ask the user to check
  the appearance when useful. For phone layout checks in Safari, use the shared
  iOS Simulator named `Ox`; boot it when it is shut down and never create,
  clone, or delete a simulator.
- An agent runs `make run-dev` as its own background task, with its output
  left unredirected. Once Ox serves, the task's output ends with Ox's address,
  such as `http://127.0.0.1:57683`; the agent reads it from there and gives it
  to the user, along with the Tailscale URL when configured. Frontend edits in
  that checkout apply live; `make restart-dev` rebuilds Go changes.
- An agent runs the tests a change can break: `make test-go` for Go, and the
  web client's unit and Playwright tests for the web client. Each check runs a
  test once; rerunning a failing test to get a pass is never a fix.
- A failing Playwright test gets one rerun. When the rerun passes, the test is
  flaky: the agent stops and reports it with the failing run's trace. A flaky
  test is fixed or deleted, never rerun until it passes.
- When something you cannot change blocks a check, stop and ask the user, with
  the command and its error.

## Pull requests

- Start development work from `origin/dev`. Open pull requests with
  `--base dev` and squash-merge them. The fast Linux development CI check
  does not replace the local checks under Tests. Work lands as a pull
  request unless the user asks otherwise.
- Promote `dev` to `main` only at the user's request. Use a merge commit after
  Release CI passes. Tag only a versioned release the user requests, with the
  version they choose. Follow
  [Branches and releases](CONTRIBUTING.md#branches-and-releases).
- The Screenshots workflow comments on each pull request with the scene images
  it changes. Before opening a pull request that changes the web client, run
  `make screenshot-diff` and check that the scenes it lists are the ones the
  change means to affect.

## Docs

Code describes the implementation, and Git records history. Comments explain
only non-obvious reasons. Each fact lives in one document, and others link to
it. `README.md` owns what Ox is, `CONTRIBUTING.md` the development commands,
and `AGENTS.md` the instructions for every agent. Each document in `docs/` opens with
frontmatter: `covers` states what the document is about, and `does_not_belong`
lists what stays out of it, naming where each kind of content goes when it has a
home. Read a document's frontmatter before adding to it, and add nothing it
lists.

For every change, check the affected user guides as well as the developer
docs against the resulting behavior. When a change adds or alters a feature,
workflow, setting, or visible state, update the guides that teach it, including
any affected screenshots, in the same pull request. Updating developer docs
alone does not satisfy this requirement.

Edit a document only when the change alters a fact it owns. Write
declaratively, as if the right way were known from the start. `make format-docs`
formats `docs/`; the pre-commit hook refuses unformatted documents. Planned
work and defects live in GitHub issues labeled `enhancement` and `bug`.
