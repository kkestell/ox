# Review: native composer in Ox.app

## Scope and coverage

Uncommitted diff on `native` (base commit 6dfb7aa) against `agents/plans/2026-11-30-native-composer.md`: `macos/Sources/{Ox,OxKit}`, tests, fixtures, `README.md`, and `docs/architecture.md`. Contained, client-only change; no children started.

Gaps:

- The live checks (a Haiku session through `make dev`'s `oxd`, and Return during input-method composition) were not run; they need a person at the keyboard. The reviewed code decides them in `ComposerView.swift`.
- `ComposerView` rendering was checked by build only.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                        |
| -- | -------- | ------------ | -------- | ------ | -------------------------------------------- |
| F1 | Low      | Correctness  | Rejected | —      | Settings menus disappear while a load shows  |

## F1. Settings menus disappear while a load shows

Low · Correctness · Rejected · `macos/Sources/Ox/ComposerView.swift:97`

`store.settings` needs a live transcript, so during a reload (`.loading` with a previous transcript) the menus vanish and the composer's height changes briefly.

### Action

Rejected: cosmetic, brief, and the plan says the menus follow `oxd`'s settings, which a loading transcript does not have.

## Checks run

- `make mac-test`: 63 tests pass.
- `swift build` in `macos/`: succeeds.
- Spot-check: removing `failRequests()` from the `.closed` path fails `lostConnectionFailsASendAndReturnsItsText`; restored.
- Intent: no requirement changes in the diff, matching the plan. Return sends and Shift+Return adds a line; menus sit under the text with Send/Stop at the right; archived sessions show no composer. A session waiting on an approval shows Stop when the draft is blank, as the web does.
- Message IDs match `internal/server/id.go` `encodeID`.
- Reply, update, and `.closed` orderings trace correctly in `Store.applyReply`, `applyChatReply`, and `applyToChat`.
- Not run: live checks above.

## Verdict

Ready to commit. No open findings; live checks remain for the user.
