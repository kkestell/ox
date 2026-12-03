# Approval card in the composer

## Scope and coverage

Uncommitted changes on branch `approval-in-composer` over base `3afbc7c` (HEAD, `git merge-base origin/main HEAD`): `apple/Sources/Ox/ApprovalsView.swift`, `ComposerView.swift`, `SkillMenu.swift`, `apple/Sources/OxKit/Store.swift`, `apple/Tests/OxKitTests/StoreTests.swift`. No plan; the intent is the parent session's brief: the front approval's card replaces the prompt and attachments inside the composer's glass box, the draft waits unseen, the attach button hides, the action button is Stop; `offeredSkills` is empty and `canSend` false while an approval waits; the skill menu's rows fade in after it appears.

Reviewed by tracing `ComposerView`, `TranscriptView.sessionView`, `PromptEditor`, `ApprovalsView`, `Commands.swift`, and the `Store` rules (`front`, `canSend`, `offeredSkills`, `isWorking`, `canStop`, `beginAttachment`). No open `bug` issue covers this code.

Gaps:

- **Unconfirmed: Return can allow a tool call the user has not read.** `PromptTextView` consumes plain Return in `doCommandBy` (`PromptEditor.swift:82`), which is what keeps Return in the composer from reaching the card's Allow button (`.keyboardShortcut(.defaultAction)`, `ApprovalsView.swift:100`). With this change the editor leaves the window the moment an approval arrives. A user typing the next prompt while Claude works, who presses Return just as a permission request lands, no longer has a text view to take the key; it likely falls through to the window's default button, Allow, and approves a call the user never saw. The same holds for a question form's Next/Submit. This needs a keystroke in the running app to confirm, which this review was told not to do. Check by hand: type in the composer of a working session, let a permission request arrive, press Return.
- `make ios` and the iPhone UI tests are run by the parent session; their results are not part of this review.

## Summary

| ID | Severity | Category      | Action | Status | Title                                                  |
| -- | -------- | ------------- | ------ | ------ | ------------------------------------------------------ |
| F1 | Medium   | Intent        | Fix    | Open   | No prompt can be sent while an approval waits          |
| F2 | Low      | Construction  | Fix    | Open   | A drop while the card shows attaches images unseen     |
| F3 | Low      | Documentation | Fix    | Open   | Composer comment says Escape stops during an approval  |
| F4 | Low      | Testing       | Fix    | Open   | No screenshot of the card in the composer              |

## F1. No prompt can be sent while an approval waits

Medium · Intent · Fix · `apple/Sources/OxKit/Store.swift:525`

Before the change, `canSend` ignored waiting approvals, so a user could send a prompt while a permission request or question waited, and it queued as pending. Now `canSend` is false and the editor and attach button are gone while an approval waits. That contradicts **One prompt at a time** ("While the agent works, the user can send a prompt …"), and narrows **Attaching images** (picking and pasting are unavailable while the card shows). The requirements file is unchanged.

### Evidence

`canSend` gains `front(id) == nil` (`Store.swift:525`); `ComposerView.box` swaps `prompt` for `PendingView` and drops `AttachButton` when `front` is non-nil (`ComposerView.swift:88-100`). `StoreTests.aWaitingApprovalHoldsTheDraft` asserts `!canSend` with a sendable draft.

### Action

Bring the user this text for **One prompt at a time** and commit it once approved:

> - **One prompt at a time.** While the agent works, the user can send a prompt, which the agent takes into the running turn after its current step, or runs next if the turn ends first. Until the agent takes it, the prompt shows as pending at the end of the transcript and Send is unavailable, as it is while a message from another session is pending or waiting; once taken, it becomes a normal prompt where the agent took it. While an approval waits, it takes the composer's place: no prompt is sent and no image attached until it is answered or withdrawn, and the unsent text and images return then.

**Attaching images** then needs no edit, since the approval sentence covers it.

## F2. A drop while the card shows attaches images unseen

Low · Construction · Fix · `apple/Sources/Ox/TranscriptView.swift:94`

The attach button hides while a card shows, but dropping images on the session still attaches them: `sessionView`'s `dropAttachment` is decided by its own rule (`composing`, not archived) and ignores waiting approvals. The images go into the hidden draft; the user sees at most a brief "Loading images…" and nothing else, so the drop looks like it failed. A second drop duplicates them, and both sets appear when the approval ends. Whether a session takes images is now decided in two places, the composer's `approval == nil` and `TranscriptView`'s condition.

### Evidence

`TranscriptView.swift:94-96` builds `dropAttachment` from `session`, `composing`, and `!session.archived`; `.droppingImages(beginAttachment: dropAttachment)` covers the whole session view (`:121`). `Store.beginAttachment` and `attach` add to `chats[id].images` regardless of approvals (`Store.swift:475-497`).

### Action

Give the rule one owner: add `Store.canAttach(_:)`, false while `front(id)` is non-nil, and have both the composer's attach button and `TranscriptView`'s `dropAttachment` read it. Extend `StoreTests.aWaitingApprovalHoldsTheDraft` to assert `!canAttach(top)`.

## F3. Composer comment says Escape stops during an approval

Low · Documentation · Fix · `apple/Sources/Ox/ComposerView.swift:10`

The comment states that while the session works, Escape stops it. Escape reaches `menuKey` only through the editor (`PromptEditor.swift:89`), which is gone while a card shows, so Escape does nothing then. Stop's button and ⌘. still work.

### Action

Say that Escape stops the session while the prompt shows, in the comment's existing sentence.

## F4. No screenshot of the card in the composer

Low · Testing · Fix · `apple/Sources/Ox/ComposerView.swift:88`

The change alters what Ox.app shows, and `AGENTS.md` ("Verification") requires a look at Ox.app as a screenshot the agent reads. None is reported. The user saw the design live, which covers its look but leaves no record for the iPhone layout or the question form.

### Action

Capture the composer with a permission card and with a question form on Mac, and the permission card on the iPhone Simulator, from a stand-in `oxd` serving a waiting approval as `scripts/hero.py` does, and read the images.

## Checks run

- None run by this review. `make mac-test` is reported passing by the parent on the reviewed tree; `make ios` and the iPhone UI tests are with the parent; the look at Ox.app is F4.

## Verification 1

Checked the working tree over `3afbc7c` after the fixes (latest source edit `ApprovalsView.swift`, 13:59). Checks reported by the implementing session after its last edit: `make mac-test` passed (220 tests), `make ios` built, `apple/iOS/test.py` passed on a fresh simulator. Not rerun, as instructed. Screenshots `/tmp/oxuser/mac-card2.png` (14:01) and `/tmp/oxuser/ios-card.png` (14:09) postdate the last edit, and this review read both.

| ID | Status   | Evidence                                                                                                                                                                                         |
| -- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 | Resolved | `docs/functional-requirements.md` "One prompt at a time" carries the proposed sentence word for word, which the user approved.                                                                   |
| F2 | Resolved | `Store.canAttach` (`Store.swift:475`) is false while `front` is non-nil. The attach button (`ComposerView.swift:97`) and `dropAttachment` (`TranscriptView.swift:94`) both read it. `StoreTests.aWaitingApprovalHoldsTheDraft` asserts `!canAttach`. |
| F3 | Resolved | `ComposerView.swift:10` now limits Escape to while the prompt shows.                                                                                                                             |
| F4 | Resolved | Mac and iPhone screenshots show the permission card inside the glass box, no attach button, the settings menu, and Stop. Mac's Allow is prominent. The question form is not captured; its change is only the removed card background. |

The unconfirmed Return-to-Allow path in Gaps is settled by the user's decision: Allow no longer takes `.keyboardShortcut(.defaultAction)` (`ApprovalsView.swift:99`), so plain Return does not allow, and ⌘Return in the Session menu (`Commands.swift:34`) still does. Next and Submit keep Return and stay disabled until the shown question is answered, so a form that arrives mid-typing does not advance on its own. No requirement states a Return shortcut for Allow, so no requirement changes.

No new findings.

## Verdict

Ready to commit. F1–F4 are resolved.
