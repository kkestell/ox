# Review: slop hunt cleanup (PR #377)

## Scope and coverage

Reviewed the five commits `origin/main..HEAD` on `slop-hunt-cleanup` (`a5222d1`, `6dd8659`, `cf1e151`, `bfb19e6`, `382b1cc`; HEAD `382b1cc`) against base `0e7a6d4`, with a clean working tree. There is no plan. The brief is issue #366 and `agents/audits/2026-12-04-slop-hunt.md`: remove the confirmed findings with no change to what a user or client observes (wire protocol, error text, stored data, UI text). Skipped findings and SM-7, BA-1, and VW-9 are out of scope.

Every changed hunk was traced against the code it replaced and its callers. The merged code is equivalent in each case checked, including:

- `session.stop` now guards a nil agent, and every former caller's guard is gone. `told` drops its nil check because its only caller runs only when `reportsTo()` is set, and `reporting` is created whenever it is.
- `messageInput` builds the same two message texts. `SessionTools` produces the same Claude and Ur instruction text.
- `controlRequest` decodes once. Hook callbacks with a missing, null, or malformed `input` take the same path as before. `end` evaluates `configuring.fail`, which is pure, before `tracker.End`.
- `Store.CronCreated` makes the same decision as `ToolNames` plus `slices.Contains`, and logs the same read error.
- `queryEach` and `execEach` keep the transactions and the iterator contracts.
- The Auto rule edits (`readOnly`, `httpWrites`, guards in `write`, `tempPath`, and `unwrap`) remove only entries and guards that cannot be reached.
- Ur's `Stop` now uses `Idle()`, which equals `State() != idle` because Ur never sets background tasks.
- Swift `Model` now requires `efforts`. Every catalog oxd serves goes through `config.check`, which sets it to `[]`.
- `shownWorkspaces` reads `sessionGroups`, which applies the same hidden filter and name order. `free`, `available`, and `answers` are equivalent to the guards they replace.
- The view extractions keep each title and string. `ToolView` has one caller, which always passed `setExpanded`.

Gaps:

- No check was run here, per the brief. The checks reported as passing on HEAD are `make test`, `make mac-test`, `make ios`, and MacUITests build-for-testing.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                            |
| -- | -------- | ------------- | -------- | ------ | ---------------------------------------------------------------- |
| F1 | Low      | Testing       | Waived   | —      | `make live` and the Mac UI tests reaching the changed views not run |
| F2 | Low      | Testing       | Fix      | Open   | Dial of a removed socket file is no longer tested                |
| F3 | Low      | Documentation | Fix      | Open   | `catalogFixture`'s comment now heads `editedListing`             |
| F4 | Low      | Testing       | Rejected | —      | Test no longer checks that initialize declares the Stop hook     |

## F1. `make live` and the Mac UI tests reaching the changed views not run

Low · Testing · Waived · `internal/claude/approval.go:15`

The change rewrites how Ox decodes Claude's control requests (`approval.go`), how a Claude agent ends (`agent.go`), Claude's and Ur's system prompt text, and Ur's engine. Under `AGENTS.md` ("Verification"), that is a change to how Ox drives Claude Code, which needs `make live`. It also restructures Mac views: the permission reply field, Settings' iPhone and OpenRouter tabs, the reconnecting label and no-listing placeholder, message headers, tool rows, and the new-session menus. The Mac UI tests that reach those views are the check that observes them. Neither check is among those reported for HEAD, and the brief kept this review from running them.

### Evidence

The brief lists `make test`, `make mac-test`, `make ios`, and MacUITests build-for-testing. Build-for-testing compiles the UI tests and runs none.

### Action

Waived. The user excluded UI tests; make live passed for Claude and Ur on the harness commit.

## F2. Dial of a removed socket file is no longer tested

Low · Testing · Fix · `apple/Tests/OxKitTests/DaemonLauncherTests.swift:128`

The commit removed one of the two `notListening` expectations in `anExitAfterAnsweringLeavesThePlainDialError`, following AT-10. The two were not duplicates. The first dials a socket file with no listener (`ECONNREFUSED`). The second, after `unlink`, dials a path with no file at all (`ENOENT`). `dial` maps both to `DialError.notListening` (`Connection.swift:245`). `Store.failedToConnect` treats `notListening` as "oxd not up yet" and shows no error. That covers what Ox.app sees after oxd exits cleanly and removes its socket. Only the `ECONNREFUSED` case is tested now. If the `ENOENT` mapping broke, the Mac app would show "No such file or directory" whenever oxd is down, and no test would catch it.

### Evidence

`git show origin/main:apple/Tests/OxKitTests/DaemonLauncherTests.swift` has the second `#expect` after `unlink(socket)`. `rg notListening apple/Tests` now finds only the remaining one, plus a `StoreTests` case that injects the error directly.

### Action

After the existing expectation, restore `unlink(socket)` and the second `notListening` expectation in the same test. Add a one-line comment naming the case: a removed socket file, as a clean oxd exit leaves.

## F3. `catalogFixture`'s comment now heads `editedListing`

Low · Documentation · Fix · `apple/Tests/OxKitTests/StoreTests.swift:147`

The new `editedListing` helper was inserted between `catalogFixture`'s comment and its declaration. The comment "catalogFixture is harness.jsonl's harness/list result." now sits above `editedListing`'s own comment, and `catalogFixture` has none.

### Evidence

`StoreTests.swift:147-160`.

### Action

Move `editedListing` and its comment below `catalogFixture`, or move the `catalogFixture` comment back above its declaration.

## F4. Test no longer checks that initialize declares the Stop hook

Low · Testing · Rejected · `internal/claude/park_test.go:26`

CL-3 removed the lines that parsed `initializeRequest` to find the Stop hook's callback ID. They also failed the test when `initializeRequest` declared no Stop hook. No other test checks that declaration.

### Action

Rejected. The check parsed a production constant and asserted that the constant contains a key. Whether Claude then sends Stop hooks is Claude's behavior, which only a live run observes. Losing the declaration would leave `mayHaveSchedules` set after a CronCreate call. Such a session would never park, the safe direction: no work is lost.

## Checks run

- None. The brief reports `make test`, `make mac-test`, `make ios`, and MacUITests build-for-testing as passing on HEAD `382b1cc`, and asked for no reruns and no UI tests.

## Verification 1

Checked commit `f4b51ca`, which changes only the two test files. No check was run here. The fix session reports `make mac-test` passing on `f4b51ca`. The user waived F1.

| ID | Status   | Evidence                                                                                                                                             |
| -- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | —        | Waived by the user                                                                                                                                   |
| F2 | Resolved | `DaemonLauncherTests.swift:134-140` unlinks the socket and expects `notListening` again, with the case named; `make mac-test` passed on `f4b51ca` |
| F3 | Resolved | `StoreTests.swift:157` puts the comment back above `catalogFixture`; `editedListing` keeps its own                                                 |

No new findings.

## Verdict

`Ready to commit`: F2 and F3 are resolved, and the user waived F1.
