# oxd assigns every prompt's ID

## Scope and coverage

The uncommitted changes on `oxd-assigns-prompt-ids`, based on `0e7a6d4` (`git merge-base origin/main HEAD`, also `HEAD`), checked against
`agents/plans/2026-12-04-oxd-assigns-prompt-ids.md` (#365). This includes `internal/server/worktree_test.go`, an approved change outside the plan's file list: `TestWorktreeCreationFails` sends no `message_id` now, and it checks the dropped first prompt against the ID in the reply.

Traced: `session/send` and `session/create` in `oxd` (`sendSession`, `sendPrompt`, `createSession`, and when `createTopLevel` queues the reply); in every harness, where `Send` publishes `prompt_queued` and where `Take` publishes `prompt`; in Ox.app, `Chat` (`take`, `restore`, `taken`, `dropped`, `reconcile`, `pending(queued:)`, `outgoing`, `acting`), the `Store` paths `send`, `create`, `applyCreationReply`, `applyToChat`, `failRequests`, `applyReply`'s transcript branch, `applyChatReply`, and how `apply` orders batches; `Wire` encoding and decoding; `TranscriptView`'s pending row; and the docs diff. Every in-repo client of `session/send` and `session/create` (`apple/macOS/test.py`, `apple/iOS/test.py`, the Mac UI fixtures, `scripts/hero.py`) sends no `message_id` and reads no `session/send` reply shape the change alters.

Gaps:

- No UI test or screenshot. The user does not allow UI tests. The pending row draws the same view as before, and only the choice of when it shows moved, into `Chat.pending(queued:)`, which `StoreTests` covers.

## Summary

| ID | Severity | Category     | Action   | Status | Title                                                                  |
| -- | -------- | ------------ | -------- | ------ | ---------------------------------------------------------------------- |
| F1 | Low      | Testing      | Fix      | Resolved | The reply-first cancellation case never reaches `prompt_cancelled`     |
| F2 | Low      | Conventions  | Fix      | Resolved | `Chat.pending(queued:)` shares a name with `Chat.pending`              |
| F3 | Low      | Settling     | Rejected | —      | Fake harness shows the pending row again between `prompt` and the reply |
| F4 | Low      | Construction | Rejected | —      | `sent` beside an in-flight `.send` is representable                    |

## F1. The reply-first cancellation case never reaches `prompt_cancelled`

Low · Testing · Fix · `apple/Tests/OxKitTests/StoreTests.swift:515`

The plan says `cancelledPromptReturnsOnceWhicheverComesFirst` checks that a prompt comes back once in both orders, and that the update-first order works through the reply's reconcile. Neither variant writes a `prompt_queued` before the reply. In the reply-first variant, the reply sets `sent` to `p1` and reconciles at once against a live queue without `p1`. That reconcile restores the prompt, so the `prompt_cancelled` that follows matches nothing. Both variants pass through `reconcile`, and neither reaches `Chat.dropped` through `applyToChat`. That is the path a real Stop, exit, or park takes. The test also passed this way before the change. The change rewrote it, though, and the plan relies on what it is supposed to show.

`stopIsOfferedWhileWorkingAndHoldsEverythingElse` (`:647`) does reach `dropped` after a send's reply, and `aPromptDroppedAtStartupReturnsToTheNewSessionsComposer` reaches it after a creation. The behavior has coverage. This test's name just claims more than it checks.

### Evidence

From the source: `applyChatReply`'s `.sent` branch calls `reconcile(queued: Set(live.queued…), …)`. With an empty queue and an empty `taken`, `reconcile` calls `dropped` itself, which clears `sent` before the batch's next line is applied.

### Action

In both variants, write `update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."])` before the pair. Then the reply-first variant keeps `sent` at the reply and returns the prompt only on `prompt_cancelled`. The update-first variant returns it through the reply's reconcile. The existing assertions (draft `Go.`, images `sent + since`, no error) then check that each path restores the prompt once.

## F2. `Chat.pending(queued:)` shares a name with `Chat.pending`

Low · Conventions · Fix · `apple/Sources/OxKit/Chat.swift:134`

`Chat` already has `pending: SettingsPatch?` (`:93`), the configuration in flight, which `Store.settings` and `Store`'s pending-field lookup read. The change adds `pending(queued:) -> Outgoing?`, the prompt row. Now `chat.pending` and `chat.pending(queued:)` mean unrelated things on the same type, and a reader of `Store.swift:581` or `TranscriptView.swift:160` has to check the call shape to know which one it is. The plan chose the name. Renaming costs a few call sites.

### Evidence

`Chat.swift:93` and `:134`. Call sites: `Store.swift:581`, `:597` (the settings patch); `TranscriptView.swift:160`, `:192`, `ChatTests`, `StoreTests` (the prompt).

### Action

Rename the method to `pendingPrompt(queued:)` and update its call sites and tests. The view's `pending:` parameter can stay. No new test is needed.

## F3. Fake harness shows the pending row again between `prompt` and the reply

Low · Settling · Rejected · `apple/Sources/OxKit/Chat.swift:134`

While a `.send` is in flight, `pending(queued:)` returns the prompt whenever the queue is empty. A harness that takes the input inside `Send` publishes `prompt_queued` and then `prompt` before `oxd` queues the reply. Between `prompt` and the reply, the pending row would show again under the user row the prompt has already become. Before the change, the `prompt` update cleared `outgoing` by its client-chosen ID.

### Action

Rejected: normal use does not reach it. Only `internal/fake` calls `tracker.Take()` inside `Send`. Claude (`internal/claude/prompt.go:186`), Pi (`internal/pi/agent.go:366`, `:389`), and Ur (`internal/ur/agent.go:142`) take an input only on a later process event. The session goroutine handles that event after the `session/send` operation has queued its reply.

## F4. `sent` beside an in-flight `.send` is representable

Low · Construction · Rejected · `apple/Sources/OxKit/Chat.swift:55`

`Chat` stores `request` and `sent` separately, so the types allow a `.send` in flight while `sent` is set. The design forbids that state.

### Action

Rejected: no path builds it, and ruling it out costs more than keeping it. `take` clears `sent` before `send` sets the request. `applyChatReply` and `applyCreationReply` clear the request before they set `sent`. `pending(queued:)` and `outgoing` both read the request first. A `.configure` or `.interrupt` request does exist beside `sent`, so making one enum of both would need a second axis for those cases.

## Checks run

- None by this review. `/ox-dev-work`'s report says `make test`, `make mac-test`, `make mac`, `make ios`, and `make docs` passed on the final tree. Those cover the Go server, the shared app logic, both app builds, and the doc formatting the change touches.
- Not run, and not required:
  - `make live`: how Ox drives Claude Code does not change, and the live tests already read the ID in `session/send`'s reply and send none.
  - `make mac-ui`, `apple/iOS/test.py`, `apple/macOS/test.py`: the user does not allow them.

## Verification 1

Checked the uncommitted tree on `0e7a6d4` after the fix session. The diff grew by one line net (281 insertions against 280), the `prompt_queued` write; the rename touches only the method and its call sites. No checks run here. The fix session reports `make mac-test`, `make mac`, and `make ios` passed. Those cover `ChatTests`, `StoreTests`, and both builds of `TranscriptView`. No Go code changed.

| ID | Status   | Evidence                                                                                                                                                                                                                                                                                             |
| -- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 | Resolved | `StoreTests.swift:524` writes `prompt_queued` for `p1` before both orders. Reply-first: the reply's reconcile keeps `sent`, because the queue holds `p1`, and `prompt_cancelled` then restores the prompt through `dropped`. Update-first: the cancel empties the queue first, and the reply's reconcile restores the prompt. |
| F2 | Resolved | `Chat.pendingPrompt(queued:)` at `Chat.swift:134`; call sites at `TranscriptView.swift:160` and `:192`, `ChatTests`, and `StoreTests`. `Chat.pending` is again only the settings patch.                                                                                                                |

No new findings.

## Verdict

`Ready to commit`.
