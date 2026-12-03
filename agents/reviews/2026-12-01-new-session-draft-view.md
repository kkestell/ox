# Start a new session from an empty session view

## Scope and coverage

The uncommitted changes on branch `new-session-draft-view` against base
`cc4c3da` (HEAD, `git merge-base origin/main HEAD`): `AGENTS.md`,
`docs/architecture.md`, the Ox.app sources (`Commands.swift`,
`ComposerView.swift`, `OxApp.swift`, `TranscriptView.swift`, the deleted
`NewSessionView.swift`), `OxKit` (`Chat.swift`, `NewSession.swift`,
`Store.swift`), and their tests, checked against
`agents/plans/2026-12-01-new-session-draft-view.md` (uncommitted, part of the
change). The plan's product questions are settled as written. The workspace
picker is the plan's stated fallback, a `ToolbarItem(placement: .navigation)`
menu, as `toolbarTitleMenu` showed no affordance in `make dev`.

Traced: every path that creates, moves, shows, or ends the draft and its chat
(`openNewSession`, `editNewSession`, `create`, `applyChatReply` and
`applyCreationReply`, `recover`, `recoverIfCreated`, `failRequests`, the
listing reply, `workspace/removed`, `session/destroyed`); `canSend`/`send`
routing for the draft's ID through the composer, Return, and the Session menu;
the Session menu's other items for an ID outside the listing; and oxd's order
of `session/created` before the `session/create` reply
(`internal/server/create.go`, `publishLocked`), on which the success path's
loading view relies to show the pending prompt and composer at once.

Gaps:

- How the draft looks in Ox.app (the toolbar workspace menu, the settings row
  with the worktree toggle, focus on appearing) was not looked at in this
  review; the implementer's `make dev` look is the evidence for it.

## Summary

| ID | Severity | Category | Action   | Status | Title                                                      |
| -- | -------- | -------- | -------- | ------ | ---------------------------------------------------------- |
| F1 | Low      | Intent   | Rejected | —      | A lost-reply recovery after leaving the draft does not open |

## F1. A lost-reply recovery after leaving the draft does not open

Low · Intent · Rejected · `macos/Sources/OxKit/Store.swift:591`

*Lost creation reply* says Ox.app "opens the session with the prompt unsent".
`recover` now selects the session only while the draft is shown; if the user
has moved to another session, the recovered session holds the prompt and the
review error in the sidebar, and the requirement text is unchanged.

### Evidence

`recover` reads `shownNewSession != nil` before ending the draft;
`creationKeepsASelectionMadeMeanwhile(lostReply: true)` asserts the selection
stays on the other session and the recovered chat holds `Go.` with the review
error.

### Action

Rejected. The plan's settled answer 2 covers exactly this case, and the
behavior is what *Creation keeps the user's view* requires of a creation that
finishes after the user moved. The sheet could not reach the case, as it was
modal, so no prior behavior changes.

## Checks run

- `make mac-test`: 161 tests in 11 suites passed.
- `swift build --product Ox` in `macos/`: the app target builds.
- `make test` and `make live`: not required; the change touches no Go code and
  not how Ox drives Claude Code.

## Verdict

Ready to commit. No `Fix` or `Record` findings; F1 is rejected.
