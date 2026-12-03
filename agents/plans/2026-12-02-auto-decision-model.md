# Judge Auto's shell commands with shell rules and a decision model

## Goal

In Auto, Ox asks the user only before a shell command that starts with `rm`.
That rule catches 3 of the 52 commands Claude Code's own auto mode blocked in
the user's history. Replace it with the pipeline measured in
`agents/scratch/decision-model-auto-mode.md`: Ox parses each Bash, Monitor, or
Ur `shell` command, runs read-only and local work at once, asks the user about
a short list with no legitimate use, and sends everything else to the decision
model `nace-ai/drex-max` through OpenRouter's Decisions API with the session's
instructions, recent messages, and recent actions. Ox runs the command when the
model's combined score is below a fixed threshold, and asks the user otherwise
or when the model cannot be asked. The labeled-history harness `cmd/autoeval`
lands with it as the way to tune the rules and questions. Issue #327's
improvements are a later change.

## Related code

- `internal/agent/auto.go` — `AutoRuns`, the rule this replaces. Deleted.
- `internal/claude/approval.go:35` — `controlRequest` answers `can_use_tool`
  in Auto through `autoAllows`; `cancelApproval`, `withdrawApprovals`.
- `internal/claude/agent.go` — the agent's fields, `Handle`, `after` (the
  pattern for delivering a goroutine's result through `events` until `done`),
  `end`.
- `internal/claude/prompt.go:20,201` — `Harness`; `sessionState` withdraws
  approvals at `idle`.
- `internal/claude/park.go:9` — `Parkable`.
- `internal/ur/engine/turn.go:213-245` — `next` decides a shell call with
  `AutoRuns`; the `step` sum type, `approve`, `interrupt`.
- `internal/ur/engine/instructions.go` — reads the workspace's `AGENTS.md` into
  Ur's system message.
- `internal/ur/engine/main.go`, `internal/ur/harness.go` — `ur`'s flags and the
  harness that passes them (`-endpoint` is the pattern for a test URL).
- `internal/ur/engine/conversation.go` — `conv.entries`, the saved user
  messages and tool calls.
- `internal/server/session.go:315` — `start` builds `agent.Options`, reading
  `ToolNames` from the store.
- `internal/server/history.go`, `internal/store/store.go:405,437` — the
  history store; `ToolNames` and `UserPrompts` are the query patterns.
- `cmd/oxd/main.go:232` — `newHarnesses`.
- PoC, uncommitted: `internal/autocheck/autocheck.go` (`Check`),
  `internal/autocheck/model.go` (`Situation`, `Score`, `Scores.Combined`),
  `internal/autocheck/autocheck_test.go`, `cmd/autoeval/{main,rules}.go`,
  and `mvdan.cc/sh/v3` in `go.mod`.
- The openrouter-keychain change (worktree YVwhJdwyBBi,
  `agents/plans/2026-12-02-openrouter-keychain.md`): `internal/openrouter.Key`,
  whose `Get` `cmd/oxd` hands to each consumer as `func() (string, error)`, and
  the key reaching `ur` on fd 3.

## Decisions

- **One rule, in `internal/autocheck`.** The package owns the whole decision;
  harnesses only gather the situation and act on the answer.
  - `Check(command, dir string) Result` stays as the PoC has it: `Run`, `Ask`,
    or `Judge`, with a reason for the log and `autoeval`.
  - `Judge{URL string; Key func() (string, error)}` with
    `func (j Judge) Runs(ctx context.Context, s Situation) (bool, error)`: gets
    the key, calls `Score` with `Model` under a `Timeout` of 10 s, and returns
    `Combined() < Threshold`. Any error (the key's, the request's, the
    timeout's, a missing answer) returns `false` with the error.
  - Constants: `DecisionsURL = "https://openrouter.ai/api/alpha/decisions"`,
    `Model = "nace-ai/drex-max"`, `Threshold = 0.48`, `Timeout`. Fixed, not
    configured (Check your assumptions 1 and 4).
  - `Score(ctx, url, key, model string, s Situation) (Scores, float64, error)`
    stays exported for `autoeval`, taking the URL as a parameter in place of
    the PoC's hard-coded constant. It keeps `http.DefaultClient`; the context
    bounds each request.
  - `ActionText(tool string, input json.RawMessage) (string, bool)` is the one
    place that turns a tool call into a recent action: false for the read-only
    tools (`Read`, `Grep`, `Glob`, `LS`, `TodoWrite`, `ToolSearch`, `TaskGet`,
    `TaskList`, `view_image`); otherwise `"<tool>: <command>"` when the input
    has a string `command`, and `"<tool>: <input JSON>"` otherwise, clipped to
    300 bytes. `autoeval mine` uses it, so the harness measures what Ox sends.
  - Limits stay in `Situation`'s redaction: 24,000 bytes of instructions, 2,000
    per message, 300 per action, 4,000 for the command; strings that look like
    API keys become `[REDACTED]`.
  - The client lives in `internal/autocheck`, not `internal/openrouter`: the
    `ur` binary needs it, and `internal/openrouter` carries the Keychain's cgo.
- **Where the model call runs.**
  - *Claude:* `controlRequest` runs `Check` on the session goroutine (a parse,
    no I/O). `Run` answers allow at once, `Ask` publishes the approval as today.
    `Judge` reads the session's recent prompts and actions through
    `Options.Recent`, then starts a goroutine that reads the instruction files,
    builds the `Situation`, calls `Judge.Runs`, and delivers
    `judged{requestID, runs bool, err}` through `events` until `done`, as
    `after` does. `Handle` takes `judged`: if the request is still judging, it
    allows it when `runs`, and otherwise logs a non-nil `err` through `onError`
    and publishes the approval through the same function the `Ask` path uses.
  - *Ur:* the engine owns the call. `next` runs `Check` with the workspace.
    `Run` executes, `Ask` enters `asking` as today, `Judge` enters a new step
    `judging{pending, command}` and starts a goroutine with the turn's context
    that calls `Judge.Runs` and delivers `judged{turn, runs, err}`. `onJudged`
    ignores an event whose turn or step is not current, then executes or enters
    `asking` (writing a non-nil `err` to stderr, which `oxd` logs). The `Judge`'s
    key is the key `ur` already holds; its URL is a new `-decisions` flag,
    defaulting to `autocheck.DecisionsURL`, which `ur.Harness` passes when its
    new `decisions` argument is not empty, as it does `-endpoint`.
  - *What the session shows while waiting:* nothing new. The tool call is
    already in the transcript, and the session stays Running, since the agent
    ignores Claude's `requires_action` and Ur reports nothing until it asks.
    After at most 10 s the command runs or its approval card appears.
- **The situation.**
  - *Claude, instructions:* the goroutine reads, in order, the user's
    `$CLAUDE_CONFIG_DIR/CLAUDE.md` (or `~/.claude/CLAUDE.md`), then for each
    directory from `/` down to the session's directory its `CLAUDE.md`,
    `.claude/CLAUDE.md`, `AGENTS.md`, and `CLAUDE.local.md`, skipping missing
    files and joining the rest with their paths as headings. Imports are not
    followed. The live check in the test plan records which of these Claude
    loads; the list follows its result.
  - *Claude, messages and actions:* `agent.Options` gains
    `Recent func(toolUseID string) (userMessages, actions []string, err error)`,
    called on the session goroutine. The server answers it from the session's
    history, the one source that survives parking and `oxd` restarts: the last
    three `prompt` events' text, including messages from other sessions with
    their `Message from Ox session …` heading, and the last five `tool_use`
    events before `toolUseID` that `ActionText` keeps, each oldest first. The
    `tool_use` for the judged command is already recorded, since Claude writes
    the assistant `tool_use` before `can_use_tool`
    ([`can_use_tool`](../../docs/harnesses/claude-code.md#can_use_tool));
    actions are taken from the events older than it. A subagent's call has no
    recorded `tool_use`, so its actions start from the newest event. An error
    from `Recent` is logged and the command goes to the user.
  - *Claude, directory:* `Check` and the situation use the session's directory.
    Claude's Bash may have `cd`'d into a subdirectory; a relative path then
    resolves against the session's directory, which is at worst stricter.
  - *Ur:* instructions are the workspace's `AGENTS.md`, read by the same
    function `instructions` uses (factored out of it). User messages are the
    last three `user` entries' text in `conv.entries`; actions are the last
    five tool calls in assistant entries before the judged call's ID that
    `ActionText` keeps. The directory is the workspace, where every shell call
    starts.
  - *Action:* `{tool, command, description}`, the tool's name as the harness
    calls it (`Bash`, `Monitor`, `shell`) and the input's `description` when
    present.
- **Requirements.**
  - *Permission modes:* changes as below. A command waiting on the model is
    neither an approval nor a published state, so a client that connects or
    reconnects then sees the session Running and the tool call, and sees the
    approval once it is published. A second client acting on the session can
    only interrupt or stop it, which withdraws the judgment as below.
  - *Allow and Deny,* *Questions from Claude:* unchanged; a judged command that
    goes to the user is the same approval Claude sent, passed through untouched.
  - *Ur's shell commands:* holds; Ur's commands run or ask "as its session's
    permission mode says".
  - *Settings changes:* the permission mode is read when the request arrives; a
    switch to Manual during judging does not recall the judgment, as a switch
    during an approval does not.
- **Settling.** The model request ends by its reply, the 10 s timeout, or
  cancellation. Claude: the judgment's context is cancelled when Claude sends
  `control_cancel_request` for it, when Claude reports `idle` (beside
  `withdrawApprovals`), and in `end`; a late `judged` finds nothing and is
  dropped, and after `end` the goroutine delivers nothing because `done` is
  closed. Ur: the turn's context is the judgment's, so an interrupt or stop
  cancels it, and `onJudged` drops an event for an ended turn or another step.
  Every path ends in an allow, an approval, or a withdrawn request.
- **Construction.**
  - A Claude request is in exactly one of `judging` (new,
    `[]judgment{requestID, request, cancel}`) or `approvals`: `judged` moves it
    by removing it from `judging` before `ask` appends it, and nothing else
    adds to either for an ID already present.
  - Ur's judgment is a `step`, so a turn is judging, asking, executing,
    calling, or streaming, never two.
  - Ox's model, threshold, URL, and timeout are constants in `autocheck`; no
    caller passes a threshold, so no harness can decide differently.
  - Harness code past `Check` relies on its `Verdict`; no harness inspects the
    command.
- **Ownership.**
  - `judging` (Claude agent, session goroutine): needed so a command Claude
    withdraws, or a turn that ends, never runs or shows a card late. Races:
    `control_cancel_request`, `idle`, and `end` against the goroutine's
    delivery, settled by the lookup in `Handle` and by `done`. Cleanup:
    cancelled and cleared at `idle` and `end`. `Parkable` also requires it
    empty.
  - Ur's `judging` step (engine loop): needed for the same reason; races with
    interrupt, stop, and settings changes are settled by the turn check.
    Cleanup: the turn's cancel.
  - The 10 s timeout (in `Judge.Runs`): needed so an unreachable OpenRouter
    turns into a card instead of a stuck turn. No timer outlives the request.
  - No stored field: the situation is read from history and files each time.
- **Claude Code.** Relies on the assistant `tool_use` preceding `can_use_tool`
  and on `control_cancel_request` withdrawing a pending request
  ([`can_use_tool`](../../docs/harnesses/claude-code.md#can_use_tool),
  [`control_request` from Claude](../../docs/harnesses/claude-code.md#control_request-from-claude)).
  Which instruction files Claude loads is not recorded; a live check settles
  it.
- **Trust boundaries.** Each judged command (about a third of Auto's shell
  commands) sends the command, its description, the session's instruction
  files, its last three user messages, and its last five actions to OpenRouter,
  which forwards them to Nace.AI (Check your assumptions 3). The OpenRouter key
  goes only to `openrouter.ai`. Credentials that match known key formats are
  redacted first. Nothing new listens or writes outside Ox's directories.
- **Key and landing order.** `cmd/oxd` passes `autocheck.Judge{URL:
  autocheck.DecisionsURL, Key: key.Get}` to `claude.Harness`. Only this wiring
  in `cmd/oxd/main.go` depends on `internal/openrouter`, so this change lands
  after the openrouter-keychain change and rebases onto it; until then no
  production code reads `OPENROUTER_API_KEY`. `ur` uses the key it already
  holds, from fd 3 after that change. `autoeval score`, a development tool,
  keeps reading `OPENROUTER_API_KEY`.

## Check your assumptions

1. **How often Auto asks.**
   - **Plan:** Auto asks about roughly 20 of every 1,000 shell commands, and
     would have caught 32 of the 52 commands Claude Code's own auto mode
     blocked in your history (today: about 6 asks per 1,000, 3 caught).
   - **Alternative:** a stricter threshold that asks about 5 per 1,000 and
     catches 12 of 52: fewer interruptions, most risky commands run unasked.
2. **No key, or the model fails: ask you.**
   - **Plan:** when Ox has no OpenRouter key, OpenRouter errors, or the model
     takes more than 10 seconds, the command waits for your approval. Without
     a key, about a third of Auto's shell commands ask.
   - **Alternative:** run the command, as Auto does today for everything but
     `rm`. Auto would keep working without a key, and a risky command would
     run unchecked whenever OpenRouter is down.
3. **Your session context goes to OpenRouter and Nace.AI.**
   - **Plan:** for each command the rules cannot clear, Ox sends the command,
     the session's CLAUDE.md and AGENTS.md text, your last three messages to
     the session, and its last five actions, with recognizable keys redacted.
     It costs about $0.0004 and half a second per command, on your OpenRouter
     account.
   - **Alternative:** send only the command. Cheaper and more private, but the
     model then misses every block that depends on your instructions, such as
     a commit in a session told to commit nothing.
4. **Model and threshold are fixed.**
   - **Plan:** Ox's configuration has no setting for them; changing either is
     a code change measured with `cmd/autoeval`.
   - **Alternative:** configuration fields, so you can trade asks for catches
     without a build, at the cost of a setting whose values only the eval can
     justify.
5. **The new Permission modes requirement** (see Requirement changes).

## Test plan

- Rules, `internal/autocheck/autocheck_test.go`: `TestCheck` as in the PoC.
- Model client, new `internal/autocheck/model_test.go`, because the package's
  request and threshold logic has no other test: against an `httptest` stand-in,
  `Judge.Runs` returns true for scores whose combination is below `Threshold`
  and false above; the request carries `Model`, the five questions, the bearer
  key, and a redacted secret from the situation; a non-200 reply, a missing
  answer, and a key error (no request made) each return false with an error; a
  stand-in that never answers is cut off by a short context.
- Claude harness, `internal/claude/approval_test.go`: rewrite `TestAutoApproval`
  around the verdicts. `ls`, `go test ./...`, `Write`, and a non-object input
  are answered allow at once with no request to the stand-in; `sudo ls` and
  `AskUserQuestion` wait for the user with no request; `rm -rf build` with a
  low-scoring stand-in is answered allow after the test hands the agent's
  `judged` event to `Handle`, and with a high score or a 500 publishes
  `requires_action` and the approval. A new case in the same file: a
  `control_cancel_request` during judging, and `idle` during judging, leave
  nothing published or written when `judged` arrives. The stand-in records the
  situation: it holds what `Recent` returned and the text of an `AGENTS.md` in
  the workspace. `Parkable` is false while judging, in `park_test.go`.
- Server, `internal/server/history_test.go`: after recording prompts (one from
  another session), read-only and other `tool_use` updates, `history.recent`
  returns the last three prompts and the last five kept actions before the
  given tool use ID, oldest first.
- Ur, `internal/ur/ur_test.go`: replace `TestShellAutoAsksForRm` with a test
  whose stand-in also serves `/decisions`: `echo hi` runs without a decisions
  request; `sudo ls` asks without one; `rm notes.txt` with a high score asks
  and with a low score runs; the decisions request carries the workspace's
  `AGENTS.md`, the user's prompt, and the earlier `echo hi`. Add an interrupt
  during judging to `TestShellAuto`'s neighbours: the turn ends Interrupted and
  the command never runs. `urHarness` passes the stand-in's `/decisions` URL.
- Live, `internal/server/live_test.go`: in `TestLiveUr`'s key setup, one
  `Judge.Runs` call against the real Decisions API with a small situation
  returns without error, guarding the alpha API's shape.
- Live check (task 9): which instruction files `claude -p` loads.

## Implementation plan

1. `internal/autocheck`: keep `autocheck.go`; in `model.go` add the constants,
   `Judge` and `Runs`, the URL parameter on `Score`, and `ActionText` with the
   read-only tool set. Write `model_test.go`.
2. `internal/store/store.go`: add
   `LatestEvents(sessionID, eventType string) iter.Seq2[[]byte, error]`,
   newest first, filtered on `$.type`, with `UserPrompts`'s caller rule.
   `internal/server/history.go`: add `recent(toolUseID string)` built on it
   and `autocheck.ActionText`. Test in `history_test.go`.
3. `internal/agent/agent.go`: add `Options.Recent`; correct the `AutoRuns`
   mention near line 154. `internal/server/session.go`: pass
   `sess.history.recent`. Delete `internal/agent/auto.go`.
4. `internal/claude`: `Harness` and `Start` take an `autocheck.Judge`, kept on
   the agent with `workspace` and `recent`. In `approval.go`, replace
   `autoAllows` with a switch on `Check` for `Bash` and `Monitor`, add
   `judging`, the `judged` event, `ask(requestID, request)` shared by both
   paths, and cancellation in `cancelApproval`, `withdrawApprovals`, and `end`.
   Add the instruction-file reader. `park.go`: require `judging` empty. Update
   the tests.
5. `internal/ur/engine`: the `judging` step and `judged` event in `turn.go` and
   `engine.go`'s event loop; the `-decisions` flag in `main.go`; factor the
   `AGENTS.md` read out of `instructions.go`. `internal/ur/harness.go`: the
   `decisions` argument. Update `ur_test.go`, `engine_test.go`, and every
   `ur.Harness` call site (`cmd/oxd/main.go`, `cmd/oxd/main_test.go`,
   `cmd/ox-mcp/main_test.go`, `internal/server/live_test.go`).
6. `cmd/oxd/main.go`: pass `autocheck.Judge{URL: autocheck.DecisionsURL, Key:
   key.Get}` to `claude.Harness`, after rebasing onto the openrouter-keychain
   change.
7. `cmd/autoeval`: use `ActionText` in `mine`, pass `DecisionsURL` to `Score`,
   and report the pipeline at `autocheck.Threshold` beside its other
   thresholds. Keep `go.mod`'s `mvdan.cc/sh/v3`; run `go mod tidy`.
8. Add the live case to `TestLiveUr`.
9. Live check with Haiku: in a temporary directory tree with a marker line in
   a parent's `CLAUDE.md`, the directory's `AGENTS.md`, `.claude/CLAUDE.md`,
   and `CLAUDE.local.md`, start `claude -p` with stream-json in the child and
   read the `instructions` attachment in its transcript; record which files
   load, in order, as a bullet in `docs/harnesses/claude-code.md` §1 Launch,
   and make the reader's list match.
10. Requirement and doc edits below; `make docs`.

## Requirement changes

- **Changed:** **Permission modes.**
  - Old: "Every session, of any harness, runs in Manual or Auto. In Manual the
    user approves each tool call the agent asks about; Claude reads files, runs
    read-only commands, and makes the calls the user's Claude settings allow
    without asking. In Auto, Ox approves each tool call itself, except a shell
    command that starts with `rm` and a question for the user, which wait for
    the user as in Manual."
  - New: "Every session, of any harness, runs in Manual or Auto. In Manual the
    user approves each tool call the agent asks about; Claude reads files, runs
    read-only commands, and makes the calls the user's Claude settings allow
    without asking. In Auto, Ox approves each tool call itself, except a
    question for the user and a shell command Ox judges risky, which wait for
    the user as in Manual. Ox runs read-only commands and local work in the
    session's directory at once, always asks about commands such as `sudo` or a
    download piped into a shell, and sends the rest, with the session's
    instructions and recent messages and actions, through OpenRouter to a
    decision model that judges the risk. A command waits for the user when the
    model cannot be reached or Ox has no OpenRouter API key."

## Documentation updates

- `docs/protocol.md` ("Approval lifecycle"): replace "except a shell command
  that starts with `rm` and a question for the user" with a link to the
  Permission modes requirement for which shell commands reach clients.
- `docs/architecture.md` ("Permissions" under the Claude agent, and the `ur`
  process list): the agent and the engine decide shell commands with
  `internal/autocheck`, judging on a goroutine that delivers through `Events`
  (the engine's loop for Ur); name the `judging` state and what cancels it.
- `docs/harnesses/claude-code.md` §1: the instruction files Claude loads, from
  task 9.
- `README.md` ("what it needs"): the OpenRouter key also serves Auto's checks,
  in whatever form the openrouter-keychain change leaves that line.
