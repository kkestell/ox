# Ox

Ox runs Claude Code, Ur, and Pi sessions side by side in Ox.app, a native app
for Mac and iPhone.

Optimize for learning and code that is cheap to change.

## Status

We test with `make dev`. Ox's test state is disposable. `make dev` runs in the
foreground until it is interrupted, so start it as a background process and load
changes into it with `make restart`.

## Source Map

```
.
├── AGENTS.md                  # agent instructions
├── agents                     # workflow records
│   ├── audits                 # /ox-dev-audit, /ox-dev-sweep, /ox-dev-docs, and others
│   ├── plans                  # plans from /ox-dev-plan
│   ├── reviews                # reviews from /ox-dev-review
│   ├── scratch                # research notes
│   └── work                   # work logs
├── .claude
│   └── skills                 # the ox-dev-* workflow skills
│       └── README.md          # how the skills divide the work
├── .githooks
│   └── pre-commit             # checks docs formatting
├── .github
│   └── workflows
│       ├── ci.yml             # PR checks
│       └── coral.yml          # Coral pull request reviews
├── .gitignore                 # untracked files
├── .golangci.yml              # Go linters
├── .worktreeinclude           # ignored files copied into new worktrees
├── bin                        # build output
│   ├── golangci-lint-*        # the linter make lint downloads
│   ├── ox-mcp
│   ├── oxd
│   └── ur
├── cmd
│   ├── autoeval               # measures Auto's check against Claude Code history
│   │   ├── main.go            # mining, scoring, and reports
│   │   ├── main_test.go       # evaluation tests
│   │   └── rules.go           # the user's Claude Bash allow rules
│   ├── ox-mcp                 # MCP forwarder
│   │   ├── main_test.go       # forwarder tests
│   │   └── main.go            # stdio forwarder to oxd
│   ├── oxd                    # daemon
│   │   ├── main_test.go       # startup tests
│   │   ├── main.go            # daemon startup
│   │   ├── menubar.go         # menu bar item with Quit
│   │   └── menubar.png        # menu bar icon, rendered from icon.svg's ring with rsvg-convert
│   └── ur                     # Ur program
│       └── main.go            # runs the engine
├── docs
│   ├── architecture.md        # how oxd and Ox.app are built
│   ├── configuration.md       # the configuration file
│   ├── functional-requirements.md # what users see and rely on
│   ├── harnesses
│   │   ├── claude-code.md     # observed Claude Code behavior
│   │   └── pi.md              # observed Pi behavior
│   ├── orchestration.md       # running several sessions on one goal
│   ├── protocol.md            # the interface oxd serves
│   └── shell-rules.md         # what Auto does with each shell command
├── dprint.json                # Markdown formatting for docs
├── go.mod                     # Go module
├── go.sum                     # dependency checksums
├── internal
│   ├── agent
│   │   ├── agent.go           # harness interface
│   │   ├── tracker_test.go    # tracker tests
│   │   └── tracker.go         # untaken inputs and published state
│   ├── autocheck
│   │   ├── autocheck_test.go  # shell rule tests
│   │   ├── autocheck.go       # Auto's shell rules
│   │   ├── model_test.go      # decision model client tests
│   │   └── model.go           # Auto's decision model client
│   ├── children
│   │   └── children.go        # processes oxd waits for and kills
│   ├── claude
│   │   ├── agent.go           # Claude agent state machine
│   │   ├── approval_test.go   # approval tests
│   │   ├── approval.go        # tool approvals
│   │   ├── ask_test.go        # one-shot prompt tests
│   │   ├── ask.go             # one-shot prompt for session titles
│   │   ├── claude_test.go     # startup tests
│   │   ├── claude.go          # Claude process and input
│   │   ├── configure_test.go  # configuration tests
│   │   ├── configure.go       # setting changes on a running process
│   │   ├── instructions.go    # the instruction files Claude Code loads
│   │   ├── messages.go        # Claude output format
│   │   ├── park_test.go       # parking tests
│   │   ├── park.go            # when the process can be parked
│   │   ├── plugin_test.go     # plugin tests
│   │   ├── plugin.go          # the ox plugin that carries the user's skills
│   │   ├── prompt_test.go     # prompt tests
│   │   └── prompt.go          # prompt lifecycle
│   ├── config
│   │   ├── config_test.go     # configuration tests
│   │   ├── config.go          # user configuration
│   │   └── default.json       # built-in configuration
│   ├── fake
│   │   └── fake.go            # echo harness
│   ├── jsonrpc
│   │   └── jsonrpc.go         # JSON-RPC messages
│   ├── openrouter
│   │   ├── key_test.go        # in-memory key tests
│   │   ├── key.go             # the key's source and the in-memory key
│   │   ├── keychain_darwin.go # the key in the macOS Keychain
│   │   └── keychain_other.go  # no Keychain outside macOS
│   ├── paths
│   │   └── paths.go           # XDG file locations
│   ├── pi                     # Pi harness
│   │   ├── agent_test.go      # agent tests
│   │   ├── agent.go           # Pi agent state machine
│   │   ├── approval_test.go   # approval tests
│   │   ├── approval.go        # tool call routing and approvals
│   │   ├── extension.go       # writes Ox's Pi extension
│   │   ├── harness_test.go    # startup check and one-shot prompt tests
│   │   ├── harness.go         # harness, startup check, and pi -p
│   │   ├── messages.go        # Pi's RPC records
│   │   └── ox.js              # Ox's Pi extension
│   ├── process
│   │   ├── process_test.go    # delivery tests
│   │   └── process.go         # harness process I/O
│   ├── server
│   │   ├── archive.go         # archiving a session and its family
│   │   ├── client_test.go     # test client
│   │   ├── conn_test.go       # connection tests
│   │   ├── conn.go            # client connections
│   │   ├── create.go          # session creation and publication
│   │   ├── files_test.go      # file tree tests
│   │   ├── files.go           # a session's file tree and file contents
│   │   ├── history_test.go    # history tests
│   │   ├── history.go         # session history
│   │   ├── id_test.go         # ID tests
│   │   ├── id.go              # Ox's IDs
│   │   ├── lifecycle_test.go  # session lifecycle cases
│   │   ├── live_test.go       # live Claude, Ur, and Pi tests
│   │   ├── mcp_test.go        # MCP tests
│   │   ├── mcp.go             # MCP connections
│   │   ├── methods_test.go    # method tests
│   │   ├── methods.go         # RPC methods
│   │   ├── report.go          # reports to a session's parent or creator
│   │   ├── server.go          # listener, workspaces, and sessions
│   │   ├── session.go         # session goroutine and lifecycle
│   │   ├── title.go           # session labels and generated titles
│   │   ├── transcript.go      # read_session transcript pages
│   │   ├── worktree_test.go   # worktree tests
│   │   └── worktree.go        # session worktrees
│   ├── skills
│   │   ├── skills_test.go     # skills tests
│   │   └── skills.go          # the user's skills directory
│   ├── store
│   │   ├── store_test.go      # store tests
│   │   └── store.go           # SQLite persistence
│   └── ur                     # Ur harness
│       ├── agent.go           # adapter from ur's reports to an Agent
│       ├── ask.go             # ur -ask
│       ├── engine             # the ur program
│       │   ├── conversation.go # conversation file and request messages
│       │   ├── engine_test.go # input, command, and stale-output tests
│       │   ├── engine.go      # event loop, commands, and stop
│       │   ├── instructions.go # system message
│       │   ├── main.go        # flags and entry points
│       │   ├── mcp.go         # Ox's MCP forwarder and its tools
│       │   ├── shell_test.go  # shell tool tests
│       │   ├── shell.go       # shell tool
│       │   ├── stream.go      # OpenRouter requests and streams
│       │   ├── turn.go        # the turn and its steps
│       │   └── view_image.go  # view_image tool
│       ├── harness.go         # harness and checks
│       ├── ur_test.go         # Ur tests
│       └── wire
│           └── wire.go        # stdio protocol between oxd and ur
├── apple                      # native client for Mac and iPhone
│   ├── Ox.xcodeproj           # iPhone app and Mac and iPhone UI test targets
│   ├── iOS
│   │   ├── Assets.xcassets    # iPhone app icon
│   │   ├── install.py         # make iphone's Release build and install
│   │   ├── Ox.xcconfig        # iPhone build settings and development team
│   │   ├── test.py            # runs the iPhone UI tests on a simulator
│   │   └── Tests              # iPhone UI tests
│   ├── macOS
│   │   ├── test.py            # runs Mac UI tests
│   │   └── Tests              # Mac UI tests
│   ├── build.sh               # builds build/Ox.app
│   ├── bundle_test.py         # opens Ox.app while its bundled oxd runs
│   ├── icon.svg               # Mac app icon source
│   ├── Info.plist             # Mac app bundle metadata
│   ├── Ox.icns                # Mac app icon
│   ├── oxd-Info.plist         # oxd helper app bundle metadata
│   ├── Package.resolved       # pinned Swift package versions
│   ├── Package.swift          # Swift package for the Mac app and shared logic
│   ├── Sources
│   │   ├── Ox                 # SwiftUI views and platform app entry points
│   │   └── OxKit              # shared state, transport, and protocol logic
│   └── Tests
│       └── OxKitTests         # shared logic tests and recorded fixtures
├── Makefile                   # build, test, run, install, and format docs
├── README.md                  # overview and quick start
├── scripts
│   ├── dev.mjs                # make dev's runner
│   ├── hero.py                # hero screenshots of Ox.app on Mac and iPhone
│   ├── metrics.py             # prints size and complexity
│   ├── stack.mjs              # runs, rebuilds, and stops make dev's services
│   └── stack.test.mjs         # stack tests
└── skills                     # orchestration skills users run as /ox:<name>
```

## Implementation

- Keep the code direct, readable, and simple. Implement the requested behavior
  completely, using the simplest coherent design, judged by the code that
  results rather than by the size of the diff.
- Handle normal use and concrete failures. Do not build machinery for unusual
  edge cases or hypothetical failures. Fail clearly when something unsupported
  happens.
- Avoid speculative abstractions, compatibility layers, automatic recovery,
  and durability guarantees. Add them only when a current requirement earns
  their cost.
- Keep state and lifecycle ownership easy to follow. Reconsider the design when
  a change needs coordination machinery to support earlier choices.
- Treat research and prior implementations as evidence, not requirements.
  Keep unresolved protocol choices open until they need a decision.
- A session's state is owned by its goroutine, and other code reaches it only
  by posting an operation to it. A harness's own goroutines only read its
  process, fire timers, and do the I/O its turn needs, and deliver what they
  produce through `Events`.
- A response is queued by the owner of the state it reports, when it reads
  that state.
- A request carries only what the user changed, and `oxd` applies it to the
  current state.
- A fact inferred from a harness's tool calls or hooks names the event that
  clears it, and has a live reproduction.
- `internal/agent` changes only for what a real harness needs. Harness
  payloads pass through the server untouched.
- Session updates have one type, `agent.Update`, sent to clients and recorded
  as history in that type.
- The body of a commit that adds a state, timer, retry, lock, or stored field
  names the user-visible behavior that needs it and the races and cleanup it
  brings.

## Correct by construction

Most of Ox's defects come from a few structures: a state the types allow but
the design forbids, one fact kept in two places, and a rule each caller
decides for itself. Build so those states cannot exist, and the defects that
need them cannot happen.

- Make illegal states unrepresentable. Fields that are valid only together,
  or only in one state, live in one value that exists only while they are
  valid, instead of beside a flag or as zero values every reader must check.
  In Swift, a state with its own fields is an enum case with associated
  values.
- Give each fact one source. Derive whatever can be derived from it instead of
  storing a copy and keeping the copy in sync. Two places that must agree
  become one place that the other reads. A request a client has sent and
  `oxd` has not answered is the client's own fact, not a copy of `oxd`'s state.
- Decide each rule in one place. When several callers handle the same case,
  such as a parked session, the case belongs to the state's owner, and the
  callers take its answer.
- Check input once, at the boundary, into a type that holds only valid values.
  Code past the boundary relies on the type.
- A design that rules out a wrong state is a simplification: it replaces the
  checks, guards, and recovery that would otherwise handle that state. Choose
  it over a smaller diff that leaves the state possible.

## Conventions

- Ox's files live in the XDG base directories, beneath an `ox` directory.
  `internal/paths` is the one place that resolves them. Whoever creates a file
  creates its directory.
- A setting or field has one name everywhere: configuration, protocol, store,
  Go, and Ox.app all use the protocol's name, such as
  `permission_mode`.
- `oxd` checks every request against the configuration it serves, the way it
  checks the configuration's defaults.
- Error messages from `oxd` follow Go style: lowercase, no trailing period.
  The standard JSON-RPC messages keep the specification's text.
- A log line about a session names it by its ID.

## Defects

- A defect is behavior a user reaches in normal use and would report as
  broken, or a failure that loses the user's work, lets anyone but the user
  reach Ox, or leaves a session unusable until a restart. Normal use is the
  workflows in `docs/functional-requirements.md`, done as their requirements
  describe, on a typical macOS setup. Behavior reached only by an
  injected fault, a contrived sequence of actions, or an unusual environment
  is not a defect, however reproducible.
- Fix every confirmed defect a change introduces or makes worse, in that
  change. A defect that predates the change and that the change does not
  touch is recorded as a `bug` issue, and its own change fixes it. A defect is
  confirmed live, from the source, or by an injected fault that stands in for
  a failure normal use reaches.
- Fix a defect at its cause. A race that normal use reaches and that leaves
  state the design says cannot exist comes from who owns the state. Fix it by
  changing who owns the state, not by handling the interleaving. A race
  between independent requests in which every outcome is valid is not a
  defect.
- A reviewer confirms a finding with one reproduction. A failure it cannot
  reproduce goes in the review as unconfirmed, and the reviewer does not chase
  it.
- A review gives each finding one of three outcomes:
  - **Fix:** a confirmed defect the change introduces or makes worse, or a
    design, test, or documentation problem in the change whose fix costs less
    than keeping it.
  - **Reject,** with the reason in the review: the finding is speculative,
    is not reached in normal use, misreads the intended behavior, or costs
    less to keep than to fix, such
    as an unmeasured scaling cost.
  - **Record** as a GitHub issue labeled `bug`: a defect that predates the
    change and that the change does not touch, or one that cannot be fixed
    yet, because it needs reproducing or depends on behavior of Claude Code or
    OpenRouter that Ox cannot change. The issue states the defect's worst
    cost, how it was found, and what it waits on.
- A review reads the open `bug` issues first. It skips a defect that an open
  `bug` issue records, unless the change resolves that issue or what the issue
  waits on has changed, and checks that the change fixes each issue it
  resolves.
- Close an issue once its defect is fixed or shown not to exist.

## Workflow

The user settles the direction and rough scope of a change with a top-level
agent, an Ox session on any harness Ox offers, which carries it through child
sessions. It starts each child with `create_session`, naming the harness, model,
and effort the steps below give it, since a child otherwise takes its parent's.
It reads a child's final reply, which Ox delivers, and not the child's
transcript. A child on a harness without skills, such as Ur, runs a skill by
reading its `SKILL.md` in `.claude/skills`.

The main checkout stays on `main` and only pulls. Each change runs in an Ox
worktree session started from the main checkout, and every step below runs in
its worktree. A worktree session holds one change: everything the user asks for
in it, related or not, is made in that worktree, on its one branch, and lands
in its one pull request. Before its first commit, the top-level agent renames
the worktree's branch for the change with `git branch -m <slug>`. A child
session that finds uncommitted work outside its brief, other than its sibling
children's, stops and reports it to the session that started it. A session
learns what other changes are in flight from Git: `git fetch`,
`git log origin/main`, and `gh pr list`. Sessions on different changes do not
message each other; a conflict is resolved at rebase. Features and
bug fixes reach `main` only by pull request, which the top-level agent merges
once its checks pass. Workflow and meta work, meaning `AGENTS.md`, the skills
in `.claude/skills`, and audits and sweeps in `agents/audits`, goes straight to
`main` when it is the worktree's only change. Its agent commits it, runs
`git fetch` and `git rebase origin/main`, and pushes with
`git push origin HEAD:main`.

The steps scale with what the change can break. A small change is one whose
whole effect a single check observes, that leaves no design decision open, and
that touches no state owner, protocol, persistence, or harness driving: a style
rule, copy, a contained bug fix with an obvious cause, or a contained change in
how Ox.app shows something. A small change may alter a requirement; the
top-level agent brings the user the new text and commits it once the user
approves. A child session on the work model below makes a small change in the
worktree, with a test of it, and runs the checks that observe it; the top-level
agent opens and merges
the pull request as steps 7 and 8 say, with no plan or review session. Coral
reviews every pull request.
Every other change takes the steps below. When in doubt, a change is not
small.

Plans and reviews are proportional to the change. A plan or review covers only
the concerns the change touches, at the length they need. Every change that is
not small takes each step below in its own child session, on Claude at high
effort: planning and review on Opus 5.5, and work and fixes on Sonnet 5.5, the
work model.

For a code change, the top-level agent orchestrates: it edits no code, runs no
tests or checks, and investigates nothing a child can. It reads code only for
the sanity checks in steps 2 and 7, and takes each check's result from the
implementing session's final reply, reading its transcript with `read_session`
when it doubts one.

When a decision the user approved turns out to need machinery the plan did not
include, the top-level agent brings the user its cost and the simpler
alternative before any session builds it.

1. A child session runs `/ox-dev-plan`. The user approves the plan's requirement
   changes with its other product questions.
2. The top-level agent sanity-checks the plan with a quick look at the code it
   names, without redoing the planning.
3. A child session runs `/ox-dev-work` on the plan.
4. A child session runs `/ox-dev-review` on the uncommitted changes for the plan.
5. A new child session runs `/ox-dev-work fix` on the review, starting from the
   review file rather than an earlier session's context.
6. The reviewing session runs `/ox-dev-review verify` on its review. Open
   findings or new regressions go to another new fix session, as step 5 says,
   until the verdict is Ready to commit.
7. The top-level agent sanity-checks the result, including the requirements
   diff, and commits the change with its plan and review in `agents/`. It runs
   `git fetch` and `git rebase origin/main`. When the commits the rebase
   brought in change the files the change edits or the code it calls, a new
   child session on the work model re-runs the checks that observe the change. When they
   change only other code in the same build, it runs the fastest check that
   builds and tests it. When the rebase resolved a conflict in code, the reviewing session runs `/ox-dev-review verify`
   on the rebased commit before the push. The top-level agent pushes with
   `git push -u origin <slug>` and opens the pull request with
   `gh pr create`, written as [Pull requests](#pull-requests) says.
8. The top-level agent waits for the pull request's checks with
   `gh pr checks <N> --watch` and fixes the cause of any that fails. It
   brings the user each decision made since the plan that changes what the
   user sees, and waits for the answer. It then merges the pull request by
   squash with `gh pr merge <N> --squash`, so its title is the commit
   subject. After the merge, it pulls in the main checkout, runs `git fetch`
   in its worktree, and, when both `git status --porcelain` and
   `git diff origin/main HEAD` are empty, resets the worktree's branch with
   `git reset --hard origin/main`, so the next change starts from `main`. When either is not empty, it reports what remains
   instead of resetting. It archives the sessions it started for the change
   with `archive_session`. It then gives the user its
   [handoff](#handoff).

The user owns `docs/functional-requirements.md`. It changes only when a change
adds, alters, or removes behavior the user can observe, and only with the text
the user approved in the plan. A bug fix leaves it alone unless the fix shows
a requirement was wrong. No agent rewords a requirement to match the code.
Plans and reviews cite requirements by title. A periodic `/ox-dev-sweep` checks
the whole repository against every requirement.

A periodic `/ox-dev-audit` finds the structures that let classes of defects
happen, drawing on past plans, reviews, and fixes as evidence. Each finding
the user chooses to change goes through the workflow above, with the finding
as the request for `/ox-dev-plan`.

Every audit finding marked to plan, from `/ox-dev-audit` or any other audit,
becomes a GitHub issue labeled `bug` that links its section in the audit.
The audit lands straight on `main`. The pull request that fixes a finding
closes its issue. An audit or review that finds an issue stale
corrects or closes it.

## Pull requests

A pull request explains its change to someone who uses Ox but has not read the
code, the issue, or the plan. It reads like a short note from one engineer to
another, in plain words.

The title is the commit subject: what the change does, as a user would say it,
such as "Complete the user's skills in Ox.app's composer".

The body takes this form and no other sections:

```markdown
One short paragraph with the big idea: what was wrong or missing, and what the
user sees now.

## Changes

- One bullet for each change in behavior.

## Testing

One or two sentences on what the tests cover and what was checked by hand.

Fixes #N
```

- Explain each concept the reader needs in a few plain words the first time it
  appears, as for someone new to it. Describe behavior rather than functions,
  flags, or error text, unless the reader needs one to recognize the change.
- `Fixes #N` closes each issue the change resolves.
- The workflow's records stay in `agents/` and in the sessions: plans,
  reviews, verdicts, whether a change counted as small, and checks skipped
  because they cannot observe the change.

### Handoff

Once the pull request has merged, the top-level agent replies to the user in
the form below and nothing else. It leads with the main point, writes plainly,
and leaves out the checks that passed, the steps it took, and the findings
it rejected.

```markdown
One or two sentences: what the change does for the user, and that its pull
request has merged.

**Pull request:** https://github.com/kkestell/ox/pull/N · **Fixes:** #N

**Files:**

- `internal/server/worktree.go` (modified)
- `internal/server/worktree_test.go` (modified)
```

It lists every file the change creates or modifies, outside `agents/`. It
omits Fixes when the change resolves no issue.

## Verification

- Each behavior a change adds or fixes has a test at the cheapest layer
  that observes it. A probe that confirms a behavior becomes
  that test. Tests check behavior through public interfaces, not the
  implementation.
- Prefer small live tests against real Claude Code processes, using Haiku only.
  They live in `TestLive`, and run with `make live`. Ur's live test,
  `TestLiveUr`, uses the built-in DeepSeek model through OpenRouter with
  `OPENROUTER_API_KEY` from `.env`. Pi's, `TestLivePi`, uses Haiku through the
  user's Pi login for opencode-go.
- A test checks Ox's behavior. In a live test the model only drives Ox: it is
  asked for the tool calls that reach the behavior, and the test asserts on
  what Ox did, such as its updates, state, files, and processes. A test
  asserts nothing about what the model writes, remembers, or chooses, and
  nothing a dependency documents for itself, such as the tools a Claude Code
  flag removes.
- Keep test setup simple; avoid elaborate mocks and fake runtimes.
- A test passes or fails on the behavior it checks alone; a test that can
  fail without a defect in the code is itself a defect. Each step waits for
  the event it needs, such as a file, a line of output, or a process's exit.
  A stand-in process moves on when the test tells it to, and a deadline only
  bounds a wait for an event that comes on its own. A stand-in that handles
  signals is a Node or Go program, whose handlers see every signal delivered.
- `make test` and `make dev` build with the race detector. A data race fails
  the test, or stops `oxd` with the race's report.
- A change is done once the checks that can observe it have run and passed:
  `make test` for Go and the dev runner; `make live` when it changes how Ox
  drives a real harness; `make mac-test` for shared app logic, `make ios` and
  `apple/iOS/test.py` for iPhone behavior, the Mac UI tests that reach the
  change for Mac behavior, `make mac-bundle-test` when it changes how Ox.app's
  bundle is built, and a look at Ox.app when it changes what the app shows. A
  check that cannot observe the change is skipped.
- The Mac UI tests take over the user's keyboard and pointer for as long as
  they run. An agent runs only the test classes or tests that reach the change,
  named with `make mac-ui ONLY=<Class or Class/testName>`, and runs the whole
  suite only when the user asks for it.
- Every check that can observe the change runs before the change is committed.
  The implementing session runs each one, and no other session runs it again;
  it concludes a check cannot run only from the command's own error. When something the agent cannot change stops a check, the
  agent stops the change and asks the user to unblock it, with the command and
  its error, and the change waits for the check.
- Each check runs once per round, after the last edit. Long checks, such as
  `make live` and the iPhone UI tests, start together in the background. The
  Mac UI tests run alone, after the iPhone UI tests finish, since the Simulator
  takes focus from them. A session starts a UI test only while no other
  session's UI tests run.
- A failure at a line the change does not reach predates the change; the diff
  and the failing line show it. The agent reruns that check once, records the
  failure as a `bug` issue unless an open one records it, and reports the check
  with the issue's number. Measuring the failure's rate, building `main` to
  compare, and repeated live runs belong to the change that fixes the issue.
- A look at Ox.app is a screenshot the agent reads. It starts `make dev` in
  the change's worktree in the background, puts the app in the state the change
  affects, finds the window's ID with `CGWindowListCopyWindowInfo` (as
  `scripts/hero.py`'s `window_id` does), captures it with
  `screencapture -x -o -l<window-id> <file>.png`, and reads the image. A state
  that a session reaches only slowly or by chance, such as a waiting message,
  comes from a stand-in `oxd` serving it, as `scripts/hero.py` does. On iPhone,
  the agent creates its own simulator with `xcrun simctl create`, captures it
  with `xcrun simctl io <simulator-id> screenshot <file>.png`, and deletes it
  with `xcrun simctl delete` once it has read the image. Clicks and keystrokes
  in Ox.app go through System Events, which needs the user's grant in System
  Settings; a look that needs them and is refused stops the change as the rule
  above says.

## Documentation

The code describes the implementation, and Git history records changes.
Comments explain non-obvious reasons or external rules. Each document owns the
facts listed for it:

- `README.md`: what Ox is, what it needs, how to run and develop it, and where
  `oxd` keeps its files.
- `AGENTS.md`: instructions for agents working anywhere in the repository.
- `docs/configuration.md`: the configuration file `oxd` reads: its
  location, fields, and the rules `oxd` checks at startup.
- `docs/architecture.md`: how `oxd` and Ox.app are built: their components, the
  boundaries between them, the owner of each piece of state, and the rules that
  span components, such as lock order and ownership transfers. Behavior a
  client or user observes belongs to `docs/protocol.md` or
  `docs/functional-requirements.md`, which it links.
- `docs/protocol.md`: the interface `oxd` serves: messages, methods, updates,
  events, and errors.
- `docs/orchestration.md`: how to run several sessions together on one goal:
  the brief a session gets, where it works, the patterns, and their costs. It
  links to the protocol and requirements for what Ox's tools do.
- `docs/shell-rules.md`: Auto's shell rules in `internal/autocheck`: which
  commands run, go to the decision model, or ask the user, and the reason each
  verdict reports. A change to the rules updates it.
- `docs/harnesses/claude-code.md`: how Claude Code behaves when driven with `claude -p`
  and stream-json, as observed.
- `docs/harnesses/pi.md`: how Pi behaves when driven with `pi --mode rpc`, as
  observed.
- `docs/functional-requirements.md`: the behavior the person using Ox can see
  and rely on, each one a user would call a bug if it broke. A requirement
  states it in the words the user would use to report it broken: outcomes, the
  limits they hit, the data that survives, what is refused and why, the order
  they depend on, and the boundaries Ox keeps. It leaves to the code and tests
  the values a designer or maintainer could change without the user calling it
  a regression, such as sizes, breakpoints, colors, placement, catalogs,
  protocol names, and internal states.

Planned work and defects live in the repository's GitHub issues, labeled
`enhancement` and `bug`.

Every fact lives in one place. A document that needs a fact owned by another
links to it instead of restating it. A change edits each fact it alters in the
document that owns it, and replaces any restatement it finds elsewhere with a
link. Most changes need no doc edits: edit a
document only when the change alters a fact it owns. Correct or delete a wrong
passage without expanding it. Add a document or a section only when asked.
`make docs` formats the documents in `docs/` with dprint, and the pre-commit
hook refuses a commit whose documents are unformatted.

A periodic `/ox-dev-docs` sweeps every document against these rules and fixes
them, leaving each requirement change for the user to approve. Its top-level
agent brings the user those changes and lands the edits as
[Workflow](#workflow) says.
