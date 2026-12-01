# Delete the web UI

## Scope and coverage

Uncommitted changes on `delete-web-ui` against base `1e9eb28` (`git merge-base origin/main HEAD`, also `HEAD`), checked against `agents/plans/2026-12-01-delete-web-ui.md`. The tree under review includes the plan's work and the top-level agent's direct edits: `Notifier.swift`'s `try await center.add`, and the revert of #295's icons in `SidebarView.swift` and `TranscriptView.swift`, keeping the tool row's waiting state. The review also covers the `AGENTS.md` and `.claude/skills/` edits that land on `main` separately, and the leftover "page" comments the implementer listed.

The requirements diff matches the plan's Requirement changes word for word, and no other requirement changed. The README, architecture, protocol, and configuration docs carry the plan's Documentation updates, and no link points to a removed anchor. The sidebar icons are an exact revert of #295's sidebar change. The tool row keeps #295's `waiting` state, which the Tool calls requirement names.

Gaps:

- `make live` and `make dev` were not re-run. The implementer ran both. Nothing in this review depends on them.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                              |
| -- | -------- | ------------- | -------- | ------ | -------------------------------------------------- |
| F1 | Low      | Documentation | Fix      | Resolved | Comments still name the page as the client         |
| F2 | Low      | Documentation | Fix      | Resolved | ox-sweep tells sandboxed children about browser checks |
| F3 | Low      | Conventions   | Fix      | Resolved | TranscriptView.swift gains a trailing blank line   |
| F4 | Low      | Correctness   | Rejected | —      | Each rebuild could restart Ox.app                  |
| F5 | Low      | Ownership     | Rejected | —      | A withdrawn approval's notification can still post |

## F1. Comments still name the page as the client

Low · Documentation · Fix · `internal/server/session.go:149`

The web client is gone, but comments and test names still call the client "the page". A reader looking for that page finds nothing, and the comments misstate who reads `oxd`'s output. Each fix changes one or two words. The implementer's list missed `cmd/ox-mcp/main.go:33`.

- `cmd/ox-mcp/main.go:33`: "a notification meant for pages"
- `cmd/ox-mcp/main_test.go`: the `page` type (lines 110–175, 621) and the comments at lines 138, 277, 334, 455, 467
- `internal/claude/agent.go:273` and `internal/ur/engine/turn.go:360`: "the page shows it stopped"
- `internal/server/history.go:55`: "as the page joins them live"
- `internal/server/session.go:149` and `:211`: "so a page can load them", "so a page need not know"
- `internal/server/methods_test.go:477` and `:2186`: "another page"

### Evidence

`git grep -nIw page` outside `agents/`. The other hits are unrelated: `read_session`'s transcript pages, `ApprovalDraft.page`, and Ur's `page` argument.

### Action

Replace "page" with "client", or "Ox.app" where the comment means what the user sees. Rename `cmd/ox-mcp/main_test.go`'s `page` type to `client`, a name the package does not use yet. No test change: these are comments and a test helper's name, and `make test` covers the rename.

## F2. ox-sweep tells sandboxed children about browser checks

Low · Documentation · Fix · `.claude/skills/ox-sweep/SKILL.md:54`

Line 54 tells a sandboxed child to run "`node --test <file>`" and to report "browser, socket, and live checks as gaps". No browser check exists now. The only Node suite is `scripts/stack.test.mjs`, and the checks that replace the browser are `make mac-test` and a look at Ox.app.

### Evidence

Read the line after the skill edits.

### Action

Make it "`go test -race ./<pkg>` and `node --test scripts/stack.test.mjs` directly … and reports Ox.app, socket, and live checks as gaps". This lands on `main` with the other skill edits.

## F3. TranscriptView.swift gains a trailing blank line

Low · Conventions · Fix · `macos/Sources/Ox/TranscriptView.swift:375`

The icon edit appends an empty line after the file's closing brace. No other Swift file ends that way.

### Evidence

`git diff HEAD -- macos/Sources/Ox/TranscriptView.swift` ends with `+` on an empty line, and `od -c` shows the file ends in `}\n\n`.

### Action

Delete the trailing blank line.

## F4. Each rebuild could restart Ox.app

Low · Correctness · Rejected · `scripts/dev.mjs:178`

`make dev`'s rebuild runs `make build mac`, which deletes and re-signs the bundle every time. If the executable's bytes changed with each signing, every Enter would restart Ox.app when nothing changed.

### Evidence

Three `make mac` runs in a row produced the same SHA-256 for `macos/build/Ox.app/Contents/MacOS/Ox`.

### Action

Rejected: the ad hoc signature is deterministic, so the hash changes only when the code does.

## F5. A withdrawn approval's notification can still post

Low · Ownership · Rejected · `macos/Sources/Ox/Notifier.swift:68`

Suppose `withdraw` runs after `post`'s `Task` has passed its `waiting` guard but before `center.add` has delivered the notification. Then `removeDeliveredNotifications` finds nothing, and the notification posts anyway.

### Evidence

Traced `post` and `withdraw`. The completion-handler form before this change had the same window between the guard and delivery. `try await` neither widens nor narrows it.

### Action

Rejected: the window predates this change, which only clears a compiler warning.

## Checks run

- `make test`: passed (Go with `-race`, lint, and `scripts/stack.test.mjs`: 20 pass).
- `make mac-test`: passed (154 tests in 11 suites).
- `make mac` three times: the Ox.app executable's hash stayed the same (F4).
- Not re-run: `make live` and `make dev`. The implementer reports both passed, and no finding turns on them.

## Verification 1

Checked the uncommitted tree on `delete-web-ui` over base `1e9eb28`. Ran `make test` (passed) and `make mac-test` (passed, 154 tests in 11 suites).

| ID | Status   | Evidence                                                                                                                                                                                                  |
| -- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `git grep -nIw page` in `cmd` and `internal` finds only `read_session`'s transcript pages and Ur's `page` argument. Each listed comment now says "client" or "Ox.app", and `cmd/ox-mcp`'s test type is `client`. |
| F2 | Resolved | `ox-sweep/SKILL.md:54` names `node --test scripts/stack.test.mjs` and "Ox.app, socket, and live checks".                                                                                                  |
| F3 | Resolved | `TranscriptView.swift` ends in `}\n`.                                                                                                                                                                     |

The fixes change only comments, one test helper's name, a skill line, and whitespace, so they introduce no new findings.

## Verdict

`Ready to commit`: F1, F2, and F3 are resolved.
