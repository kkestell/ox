# Keep the OpenRouter API key in the Keychain

## Scope and coverage

Reviewed the uncommitted changes on branch `openrouter-keychain` against base
`786ec11` (`git merge-base origin/main HEAD`), with
`internal/openrouter/` and the plan untracked, against
`agents/plans/2026-12-02-openrouter-keychain.md`. The user approved fd 3
delivery, no validation on save, and both requirement texts as planned.

The change delivers the plan's Goal. The requirement diff matches the plan's
Requirement changes word for word. `oxd` unsets `OPENROUTER_API_KEY` in both
modes, where the plan said only with `-openrouter-key-env`; this keeps
"Ur's shell commands" true now that `ur` no longer strips the variable, and
changes nothing else a user sees, so it stands.

The Keychain code was exercised with a throwaway item (`ox-review-probe`) in
the login keychain: Get on no item is `ErrNoKey`, Set adds, Set again updates,
Clear removes, and Clear again succeeds. The item was gone afterwards.

Gaps:

- The Settings window was not viewed. macOS refuses this session's
  accessibility access, so neither the implementer nor the reviewer can open
  it in `make dev`'s Ox.app.
- The signed-install checks in the plan's Test plan were not run: they
  replace the user's installed Ox.app and answer macOS's Keychain prompt, so
  the user runs them by hand.

## Summary

| ID | Severity | Category    | Action | Status | Title                                                         |
| -- | -------- | ----------- | ------ | ------ | ------------------------------------------------------------- |
| F1 | Medium   | Testing     | Fix    | Resolved | `forwarder fails` test fails when the forwarder exits first   |
| F2 | Medium   | Testing     | Fix    | Resolved | `TestLiveUr` stalls when the model runs an extra shell command |
| F3 | Low      | Testing     | Fix    | Resolved | `make test`'s gofmt check reads SwiftPM checkouts             |
| F4 | Low      | Testing     | Fix    | Resolved | No test keeps the key out of `oxd`'s children                 |
| F5 | Low      | Construction | Fix   | Resolved | A refusal's message outlives the state it explains            |
| F6 | Low      | Testing     | Record | Resolved | iPhone UI test fails at the file viewer on `main`             |
| F7 | Low      | Testing     | Fix    | Resolved | `TestLiveUr` checks the model's word for the image's colour   |
| F8 | Low      | Documentation | Fix  | Resolved | The docs name Ur as the key's only reader                     |

## F1. `forwarder fails` test fails when the forwarder exits first

Medium · Testing · Fix · `internal/ur/engine/mcp.go:151`

`TestOxTools/forwarder_fails` starts `false` as the forwarder. When `false`
has exited before `ur` writes `initialize`, the write fails with a broken pipe
and `ur` exits with `start ox-mcp: initialize: write |1: broken pipe`; when the
write lands first, the read sees EOF and the error says `ox-mcp exited`. The
test expects the second. Both are the same event, a forwarder that exited, so
the test fails without a defect. The code is unchanged by this change; the
flake is on `main` too.

### Evidence

`go test -count=300 -run 'TestOxTools/forwarder_fails' ./internal/ur/` failed
once, with the broken-pipe message above. `request` returns `ox-mcp exited`
on a read error and `write`'s error as it is.

### Action

Report a failed write to the forwarder as `ox-mcp exited` in `write`
(`internal/ur/engine/mcp.go`), since its stdin fails only once it has exited,
so both orders give one error. `TestOxTools/forwarder_fails` keeps guarding it
unchanged.

## F2. `TestLiveUr` stalls when the model runs an extra shell command

Medium · Testing · Fix · `internal/server/live_test.go:1456`

The image turn asks Ur to use `view_image` and reply with the colour. The
session runs in manual mode. The model sometimes follows `view_image` with a
`shell` call (Python reading a pixel), which waits for approval, so the turn
never ends and the test fails after a minute. The test fails on model choice,
not on a defect. It is not caused by this change: every turn before it,
including the one after the session parks, passed with the key over fd 3.

### Evidence

`TestLiveUr` failed 3 of 12 runs on the branch at line 1456. A temporary dump
of the session's updates on failure (reverted) showed `tool_use view_image`,
its result, then `tool_use shell` and an `approval` request, with nothing
after. Five runs on `main` passed, which at this rate is chance.

### Action

Make the turn independent of extra tool calls: have `turn` deny any approval
request that arrives (`session/approve` with a denial), and restrict the
list_sessions turn's "an Ox tool asked for approval" check to Ox's tools.
`TestLiveUr` carries it.

## F3. `make test`'s gofmt check reads SwiftPM checkouts

Low · Testing · Fix · `Makefile:42`

`lint` runs `gofmt -l .`, which walks `apple/.build` and `apple/build`, where
`make mac-test` and `make ios` check out tree-sitter's packages. Their example
Go files are unformatted, so `make test` fails in any checkout that has run
those targets, before a Go test runs. Pre-existing since the tree-sitter
commit, and it blocks a check this change requires.

### Evidence

`make test` in this worktree failed at `gofmt -l .`, listing 18 files under
`apple/.build/checkouts` and `apple/build/*/SourcePackages/checkouts`.

### Action

Run gofmt over the repository's own Go files only, for example
`gofmt -l $$(git ls-files '*.go')`, and the same scope in `format`. `make test`
in this worktree is the check.

## F4. No test keeps the key out of `oxd`'s children

Low · Testing · Fix · `cmd/oxd/main.go:234`

"Ur's shell commands" says commands run without `OPENROUTER_API_KEY`. The
change moves that guarantee from `ur`'s `environment()`, which
`TestShellWithoutKey` covered, to `openRouterKey`, which unsets the variable
for every process `oxd` starts. The removed test has no successor, so a change
that drops the `Unsetenv` would pass every check.

### Evidence

`grep -rn OPENROUTER_API_KEY cmd internal` finds no test of `openRouterKey`;
`TestShellWithoutKey` is deleted.

### Action

Add a test in `cmd/oxd/main_test.go` that sets `OPENROUTER_API_KEY`, calls
`openRouterKey(true)` and checks the variable is unset and `Get` returns its
value, then sets it again, calls `openRouterKey(false)`, and checks the
variable is unset. It does not touch the Keychain.

## F5. A refusal's message outlives the state it explains

Low · Construction · Fix · `apple/Sources/OxKit/Store.swift:1131`

`openRouterError` sits beside `openRouterKey`, and only a new save or removal
clears it. An `openrouter/get` reply replaces the state but leaves the
message. After a lost connection mid-save, the reload on reconnect can show
the key stored with "lost connection to oxd" under it; after a refused save
(the user denies macOS's Keychain prompt), closing and reopening Settings
shows the old refusal under the field.

### Evidence

`applyOpenRouterReply`'s `.openRouter` case sets `openRouterKey` and does not
touch `openRouterError`; `saveOpenRouterKey` and `removeOpenRouterKey` are its
only other writers.

### Action

Clear `openRouterError` when an `openrouter/get` reply lands, so the message
lives only until the stored state is read again. Extend
`lostConnectionMidSaveReturnsToAbsent` in `StoreTests.swift`: after the
reconnect, a `key_set: true` reply shows `.present` with no error.

## F6. iPhone UI test fails at the file viewer on `main`

Low · Testing · Record · `apple/iOS/Tests/PhoneUITests.swift:27`

`testOpenSessionsAndComposeWithReturn` waits for a static text
`Hello from Ox.\n` after opening `notes.txt` and does not find it. The file
viewer changed with the tree-sitter highlighting commit; the test was not
updated. This change does not touch the iPhone app's views.

### Evidence

`apple/iOS/test.py` on this branch fails at line 27. The implementer reports
the same failure on a fresh `main` worktree. No open `bug` issue records it.

### Action

Open a `bug` issue: the iPhone UI test fails at the file viewer's
`notes.txt` check on `main`, so `apple/iOS/test.py` cannot observe iPhone
changes until it is fixed; found while reviewing the OpenRouter Keychain
change, on branch and `main`; it waits on matching the test to the
tree-sitter file viewer's accessibility text.

## F7. `TestLiveUr` checks the model's word for the image's colour

Low · Testing · Record · `internal/server/live_test.go:1486`

The image turn passes only when the model's reply contains "red". The model
sometimes calls the pure red square "White" or "Green", so the test fails with
no defect in Ox, against `AGENTS.md` ("Verification"): live tests check
protocol behavior, not model wording. The image path (`view_image`, the
request to OpenRouter) is untouched by this change, so the failure predates it.

### Evidence

On the fixed tree the turn returned "White" and "Green" in runs where
`view_image` ran without approval and its result carried a stored image.

### Action

Open a `bug` issue: `make live` fails intermittently on the model's colour
word; found while verifying this review; it waits on a check that the image
reached OpenRouter's request instead of the model's description of it. It
does not block this change.

## Checks run

- Lint on tracked Go files, `go mod tidy -diff`, `go fix -diff`,
  golangci-lint: passed. `make test` as written fails at gofmt (F3).
- `go test -race -count=1 ./...`: passed. `node --test scripts/stack.test.mjs`:
  passed.
- `make mac-test`: 213 tests passed.
- `TestLiveUr` against OpenRouter: 9 of 12 passed on the branch; the
  failures are F2.
- `go test -count=300 -run TestOxTools/forwarder_fails`: 1 failure (F1).
- Keychain probe with a throwaway item: passed, item removed.
- `apple/iOS/test.py`: see F6.
- Blocked: viewing the Settings window, by macOS denying accessibility access
  to this session; the signed-install Keychain checks, which need the user to
  replace the installed Ox.app and answer the Keychain prompt.

## Verification 1

Checked the working tree after the fixes, on base `786ec11`. `make test`
passed, including lint over tracked Go files. `make mac-test` passed (213
tests). `TestOxTools/forwarder_fails` passed 300 runs. `TestLiveUr` no longer
stalls on an extra tool call; its remaining failures are F7, and one was
OpenRouter's 429.

| ID | Status   | Evidence                                                                                 |
| -- | -------- | ---------------------------------------------------------------------------------------- |
| F1 | Resolved | `write` reports a failed write as `ox-mcp exited`; the subtest passed 300 runs          |
| F2 | Resolved | `turn` denies approvals and the Ox-tool check reads the denied tools                    |
| F3 | Resolved | `lint` and `format` run gofmt over `git ls-files`; `make test` passed in this worktree  |
| F4 | Resolved | `TestOpenRouterKeyLeavesNoVariable` covers both sources                                 |
| F5 | Resolved | an `openrouter/get` reply clears the error; `lostConnectionMidSaveReturnsToAbsent` checks it |
| F6 | Open     | no `bug` issue opened                                                                   |

New finding: F7.

## Verification 2

Checked commit `0b85e14` on base `651dc63`, clean working tree. Scope: F7's
fix and the rewrite of `TestLive` in `internal/server/live_test.go`.

F6 is recorded as #328. F7 was fixed instead of recorded: the image turn asks
for `ok`, fails if `view_image` asked for approval, and checks that the
result matching `view_image`'s tool use ID carries one stored image. The
image's path into OpenRouter's request stays covered offline by
`internal/ur/ur_test.go` (`imageMessage`).

`TestLive` now runs each section in parallel, each with its own store,
`t.TempDir` workspace directory, socket directory, daemon, and client.
Nothing else is shared but read-only inputs: the `ox-mcp` binary, built once
and only executed, and the configuration. Claude's own state is keyed by
directory and session ID (`~/.claude/projects/<dir>/<token>.jsonl`), both
distinct per section; `resume after restart` globs for its own token, and
`resume after stop` matches `pgrep` on its own session ID. Durable cron jobs
are unavailable (`docs/harnesses/claude-code.md`), so `CronCreate` jobs live
in each session's process and its transcript only. The harness runs without
the skills plugin, so no plugin directory is shared. Worktrees go in the
system's temporary directory under new IDs.

Each section still tests what it did when serial:

- `failed start`: each store holds the lost session; only this section sends
  to it.
- `resume after restart` and `restored schedules`: `restart` closes this
  section's daemon and serves a new one on the same store and socket, so the
  resumed sessions and the parking period are the same as before. Neither
  restart now touches another section's daemon.
- `parking` and `list models`: each waits for its own control or session to
  park on its own 15-second daemon.
- `worktree session`: `gitEnv` sets the git environment in the parent, which
  the parallel subtests inherit; every section's Claude now runs with it,
  which no section's assertion reads.

| ID | Status   | Evidence                                                              |
| -- | -------- | --------------------------------------------------------------------- |
| F6 | Resolved | #328                                                                  |
| F7 | Resolved | the colour assertion is gone; `TestLiveUr` passed in both runs below |

New findings: none.

Checks: `make live` twice in a row on `0b85e14`. Run 1: passed, 80 s wall
time. Run 2: passed, 101 s wall time. Every `TestLive` section and
`TestLiveUr` passed in both.

## F8. The docs name Ur as the key's only reader

Low · Documentation · Fix · `docs/protocol.md:154`, `docs/architecture.md:394`

After the rebase onto #313, the key `oxd` stores is also the one Claude's
Auto sends to the decision model: `newHarnesses` passes `key.Get` to
`autocheck.Decider`, which reads the key for each judged command. The
protocol says "The OpenRouter API key Ur uses is stored by `oxd`", and the
architecture's key paragraph, under "The Ur agent", describes only the read
at each `ur` start. Neither says Claude's Auto reads the same source, or that
it reads it per judgment, so a saved or removed key applies to the next judged
command at once.

### Evidence

`cmd/oxd/main.go` `newHarnesses`: `autocheck.Decider{URL: autocheck.DecisionsURL, Key: key.Get}`;
`internal/autocheck/model.go` `Decider.Runs` calls `d.Key()` first on each
call. No document mentions the decision model's key.

### Action

In `docs/protocol.md`, name both readers: "The OpenRouter API key, which Ur
and Auto's decision model use, is stored by `oxd`." In `docs/architecture.md`'s
key paragraph, add one sentence: the Claude agent's judging goroutine reads the
key from the same source for each command it judges. No test.

## Verification 3

Checked commit `dfe5091` on base `d450767` (origin/main, with #313), clean
working tree. Scope: the rebase's conflict resolution and commit `dfe5091`.

Conflict resolution. `cmd/oxd/main.go` reads the key's source once at startup
and gives it to both harnesses: `ur.Harness(..., key.Get)` and Claude's
`autocheck.Decider{Key: key.Get}`; #313's environment-reading `openRouterKey`
is gone, and the remaining `openRouterKey(fromEnv)` unsets
`OPENROUTER_API_KEY` in both modes. `ur.Harness` takes #313's `decisions` URL
and this change's key source; `startAgent` passes `-decisions` and the key on
fd 3. Inside `ur`, #313's decider reads the fd-3 key
(`internal/ur/engine/main.go:129`), so Ur's Auto needs no environment. No
non-test code outside `cmd/oxd` and `cmd/autoeval` (a developer tool that
reads the variable itself) reads `OPENROUTER_API_KEY`. The test resolutions
replace `t.Setenv("OPENROUTER_API_KEY", …)` with an in-memory source;
`TestWithoutKey` covers a missing key and a failing source for Start and Ask.
README and the requirements diff match the plan's approved text. The Auto
requirement's "A command waits for the user when … Ox has no OpenRouter API
key" holds: `Decider.Runs` returns the source's `ErrNoKey`, and the
implementer saw the judged command ask for approval after Remove. The new
docs leave out Auto's use of the key: F8.

Commit `dfe5091`. The Keychain service `com.kkestell.ox` is the app's bundle
identifier (`apple/Info.plist`), and `docs/architecture.md` names it; nothing
else names the old service. The key field's placeholder and the Save and
Remove accessibility labels change no behavior beyond what they show.

| ID | Status | Evidence                                           |
| -- | ------ | -------------------------------------------------- |
| F8 | Open   | new; `docs/protocol.md:154` names only Ur          |

F1 to F7 stay Resolved.

Checks: the implementer's `make test`, `make mac-test` (213 tests), and
`make live` (71 s) on `dfe5091`, and the hand checks on a signed build in
Keychain mode, count as run. None was rerun. F8 is a documentation fix that no
check observes.

## Verification 4

Checked the uncommitted docs edits on `dfe5091`. Scope: F8 only.

| ID | Status   | Evidence                                                                                                    |
| -- | -------- | ----------------------------------------------------------------------------------------------------------- |
| F8 | Resolved | `docs/protocol.md` names Ur and Auto's decision model; `docs/architecture.md` adds the per-judgment read |

`dprint check` passed on `docs/`. No other check observes the edit.

## Verdict

Ready to commit.
