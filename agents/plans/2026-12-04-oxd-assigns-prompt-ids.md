# oxd assigns every prompt's ID

## Goal

Ox.app chooses the `message_id` of each prompt it sends: `Chat.take` mints a
random base58 ID with Ox.app's own copy of `oxd`'s ID format (`newID`,
`encodeID`), `session/send` and `session/create` carry it, and `oxd` uses it
after checking only its form. A prompt in `oxd`'s queue and history is `oxd`'s
entity, so its ID should have one source, as #373 made `oxd` the one source of
session IDs.

After the change, `oxd` assigns every prompt's `message_id` and returns it in
the reply: `session/send` answers `{message_id}` (as it already does), and
`session/create` answers `{session_id, message_id}`. Neither method reads a
`message_id` from the client. Ox.app learns a prompt's ID only from the reply,
holds the prompt in its request until then, and drops its ID encoder.

Nothing the user sees changes. Resolves #365, from
[F2 of the December 4 structural audit](../audits/2026-12-04-structural-audit.md#f2-oxapp-chooses-the-id-of-each-prompt-it-sends).

## Related code

- `internal/server/methods.go` — `promptParams` (`message_id` field),
  `userPrompt.messageID`, `checkPrompt` (the `isID` check), `createSession`
  (`answer`, `first`), `sendSession` (already replies `{message_id}`).
- `internal/server/session.go:148-166` — `sendPrompt`, which takes the client's
  ID or generates one.
- `internal/server/id.go` — `isID`, which exists only for the client's
  `message_id`.
- `internal/server/create.go` — `createTopLevel` queues `answer` at admission,
  before `session/created`, and posts `first` as the session's first operation.
- `apple/Sources/OxKit/Chat.swift` — `Outgoing`, `ChatRequest`, `Chat.take`,
  `restore`, `reconcile`, `acting`, `newID`, `encodeID`.
- `apple/Sources/OxKit/Attachment.swift:15` — uses `newID()` for an
  attachment's local identity.
- `apple/Sources/OxKit/Wire.swift` — `Request.sessionSend`, `promptParams`,
  `Creation.params`, `ReplyKind`, `Reply.created`, `CreatedResult`, the reply
  decoder (`:760-790`).
- `apple/Sources/OxKit/Store.swift` — `send` (`:616`), `create` (`:855`),
  `applyCreationReply` (`:874`), `applyToChat` (`:1087`), `failRequests`
  (`:1123-1137`), `applyReply`'s transcript branch (`:1276-1280`),
  `applyChatReply` (`:1291`).
- `apple/Sources/Ox/TranscriptView.swift:146, 162, 194, 286-288, 316-320` — the
  pending row and its filter.

## Decisions

- **oxd assigns the ID.**
  - `promptParams` loses `MessageID`; `userPrompt` loses `messageID`;
    `checkPrompt` loses the `isID` case. A `message_id` a client still sends is
    an unknown field, ignored as `encoding/json` ignores every unknown field.
  - `sendPrompt` always sets `input.MessageID = newID()` and returns it.
    `sendSession` keeps replying `{message_id}`.
  - `createSession` makes `messageID := newID()` before calling
    `createTopLevel`. `answer` replies `{session_id, message_id}`; `first`
    builds the input with that `messageID`. `answer` is queued at admission,
    before `session/created` and before the first operation hands the agent the
    prompt, so a client knows the ID before any update that names it.
  - `isID` and its test cases go. `newID` and `encodeID` stay.
- **Ox.app holds a prompt in its request until oxd names it.** The ID is valid
  only after the reply, so it lives in a value that exists only then:
  - `Outgoing` keeps `id`, `text`, `images`. `id` becomes the app's own handle
    for the prompt, `UUID().uuidString`, which views use (`acting`) and oxd
    never sees. Its `request(_:)` builds `.sessionSend(sessionID, text:,
    images:)`.
  - `ChatRequest.send` and `.create` carry the prompt:
    `.send(RequestID, Outgoing)`, `.create(RequestID, Outgoing)`.
  - New `public struct Sent: Sendable, Equatable { messageID: String; prompt:
    Outgoing }`: a prompt `oxd` accepted, under the ID its reply gave, until
    the harness takes or drops it.
  - `Chat.outgoing` becomes computed: the prompt in a `.send` or `.create`
    request, else `sent?.prompt`. `Chat` gains `public internal(set) var sent:
    Sent?` in place of the stored `outgoing`.
  - `acting` keeps reading `outgoing?.id`, so a send still scrolls the
    transcript to the bottom once, and the reply does not scroll it again.
- **Settling a prompt.** All matching by message ID reads `sent`:
  - `take(_:id:)` returns a new `Outgoing` (`id` defaults to
    `UUID().uuidString`), clears the draft and images, and sets `sent = nil`
    (a new send replaces an earlier prompt, as it does today). It no longer
    stores the prompt; the caller puts it in the request.
  - `restore(_ prompt: Outgoing, to draft: inout String)` puts a prompt's text
    and images back ahead of what was typed and attached since. It touches
    nothing else.
  - `taken(_ messageID: String?)`: clears `sent` when its `messageID` matches.
  - `dropped(_ messageID: String?, draft: inout String)`: when `sent` matches,
    clears it and restores its prompt.
  - `reconcile(queued:taken:draft:)` reads `sent`: queued keeps it, taken ends
    it, absent restores it. It does nothing while `sent` is nil.
  - `pending(queued: [Input]) -> Outgoing?` decides the pending row: for a
    `.send` or `.create` in flight, the prompt while `queued` is empty, else
    nil; otherwise `sent?.prompt` unless `queued` holds an input with its
    `messageID`. While a send is in flight, any input in oxd's queue is either
    the prompt oxd accepted or one that got there first, in which case oxd
    refuses this send (**One prompt at a time**: `canSend` requires an empty
    queue, and `sendPrompt` refuses while any input is queued). So oxd's row
    replaces the pending row from `prompt_queued` on, as today.
- **Store.**
  - `send`: `let prompt = chats[id, default: Chat()].take(...)`;
    `chats[id]!.request = .send(connection.send(prompt.request(id)), prompt)`.
  - `create`: `.create(request, prompt)`; `Creation.prompt` stays an
    `Outgoing`.
  - `applyChatReply`: read the request, set it nil, then:
    - `.create(_, prompt)`: `applyCreationReply(reply, prompt: prompt)`.
    - `.send(_, prompt)` with `.sent(messageID)`: `sent = Sent(messageID:,
      prompt:)`, then reconcile with the live transcript when this session's is
      live, as `.done` does today.
    - Any request with `.failure(message)`: set `error`; a `.send` also
      restores its prompt.
  - `applyCreationReply(_:prompt:)` on `.created(sessionID, messageID)`: moves
    the chat and text as today, then sets the moved chat's `sent`. On
    `.failure`, restores `prompt` to the draft with the error.
  - `applyToChat`: `.prompt(input)` calls `taken(input.messageID)`;
    `.promptCancelled(id)` calls `dropped(id, draft:)`. Updates that arrive
    while a send is in flight match nothing; the reply's reconcile settles a
    prompt the harness took or dropped before it, as today.
  - `failRequests`: `.send(_, prompt)` and `.create(_, prompt)` restore
    `prompt`. `sent` survives a reconnect and is reconciled by the next
    `session/get`, as today.
  - `applyReply`'s transcript branch is unchanged: it reconciles `sent` while
    no request is in flight.
- **Wire.**
  - `Request.sessionSend(String, text: String, images: [Data])`, without
    `messageID`. `promptParams(text:images:)`, without `message_id`.
    `Creation.params` sends no `message_id`.
  - `ReplyKind.sent`, for `.sessionSend`. `Reply.sent(messageID: String)`,
    decoded from `{message_id}` (`SentResult`).
  - `Reply.created(sessionID: String, messageID: String)`; `CreatedResult`
    decodes both, each required.
  - `newID`, `encodeID`, and `base58` leave `Chat.swift`. `Attachment` uses
    `UUID().uuidString`.
- **TranscriptView.** The parent passes `pending:
  store.chat(shown.id).pending(queued: shown.transcript.queued)`, and
  `DraftView` passes `store.chat(NewSession.chatKey).pending(queued: [])`.
  Remove the `private var pending` helper and the `!transcript.queued.contains`
  filter in the body; the body shows `QueuedView(input: Input(messageID: nil,
  text: pending.text), attachments: pending.images, gap: …)` whenever `pending`
  is set. Update the `pending` property's comment to "the prompt on its way
  that oxd's queue does not show". Change nothing else in the view.
- **Requirements.** **One prompt at a time**, **Composer after a send**, **Send
  cut off**, **Lost connection**, **Stop**, **Creating a session**, **Failed
  creation**, **Lost creation reply**, and **Actions show at once** hold as
  they are:
  - In flight: the pending row shows at once and gives way to oxd's queued row
    when `prompt_queued` arrives, which precedes the reply on the connection's
    one FIFO.
  - Refused: the prompt returns to the composer with the error.
  - Reply lost: `failRequests` returns the prompt with `lost connection to oxd`.
  - Reconnect after an accepted send: `sent` is reconciled by `session/get`.
  - A second client's prompt queued first: this send is refused and its prompt
    returns; its pending row is hidden only until that refusal.
  - Drop by Stop, exit, or parking: `prompt_cancelled` carries oxd's ID, after
    the reply, and returns the prompt.
  - Creation: the reply carries both IDs before `session/created` and any
    update for the session.
- **Construction.**
  - Every prompt's `message_id` comes from `newID` in `oxd`: no request type
    has a field for it.
  - In Ox.app, a prompt's `message_id` exists only in `Sent`, built from a
    reply. A prompt in flight lives only in its request, so an ID-less prompt
    with no request, or a request without its prompt, cannot be built.
  - `Chat.pending` is the one place that decides the pending row.
- **Claude Code.** No change: Claude receives an `oxd`-made ID, as it does
  today for every message and for prompts sent without one.

## Check your assumptions

None.

## Test plan

- Server (`internal/server`):
  - `TestSessionLifecycle` (`methods_test.go:744`): `session/create` still
    sends `"message_id": "1AfUXwLfh7d"`; assert the reply's `message_id` is
    nonempty and differs from it, and that `prompt_queued` and `prompt` carry
    the reply's. Remove the malformed-`message_id` `session/send` case
    (`:800-802`).
  - `TestLifecycle` (`lifecycle_test.go`): `createTop(worktree bool)` drops its
    `messageID` parameter and sends none; it decodes the reply's `message_id`
    into a new `lifecycle` field `firstMessageID string`. The first-prompt check
    (`:181`) compares with `l.firstMessageID`. Remove `var userMessageID`.
  - `TestIDEncoding` (`id_test.go`): keep the encoding vectors; remove the
    `isID` checks and the invalid list.
- Ox.app (`apple/Tests/OxKitTests`, `make mac-test`):
  - `ChatTests`:
    - `takeMovesTheDraftToOutgoing`: `take` returns the prompt, clears the
      draft and images, and clears `sent`; `chat.outgoing` is nil until a
      request holds it.
    - `restorePutsTheTextAheadOfWhatWasTypedSince` and
      `restoreWithoutNewTextIsTheOriginal` use `restore(prompt, to:)`.
    - The reconcile test (`:78-95`) starts from `chat.sent = Sent(messageID:
      "m", prompt:)`.
    - New `pendingFollowsTheRequestThenTheMessageID`: with `.send(RequestID(value:
      1), prompt)`, `pending(queued: [])` is the prompt and `pending(queued:
      [any input])` is nil; with `sent` for `"m"`, `pending(queued: [])` and
      `pending(queued: [input "x"])` are the prompt, and `pending(queued:
      [input "m"])` is nil.
    - Remove the `encodeID`/`newID` test (`:113-120`).
  - `WireTests`: `sessionSend` and `Creation` encode no `message_id`;
    `.sent(messageID:)` decodes from `{message_id}`; `.created` decodes
    `session_id` and `message_id`.
  - `ConnectionTests:167`: drop `messageID:`.
  - `StoreTests`: every `session/send` reply carries `["message_id": <id>]` and
    every `session/create` reply carries `"message_id"`, with the test choosing
    the ID (such as `"p1"`) and using it in the updates that follow.
    `sentPrompt` asserts the request has no `message_id` and returns only the
    request ID. Assertions on `outgoing?.id == id` become `sent?.messageID ==
    id`; `acting == [id]` becomes `acting == [outgoing!.id]`. Covers
    `sendClearsTheDraftAndTheUpdateSettlesIt`,
    `refusedSendReturnsTheTextWithTheError`,
    `cancelledPromptReturnsOnceWhicheverComesFirst` (both orders still restore
    once, the update-first order through the reply's reconcile),
    `acceptedPromptReconcilesAtTheNextSnapshot`,
    `stopIsOfferedWhileWorkingAndHoldsEverythingElse`, the creation tests at
    `:1593`, `:1734`, `:1744`, `:1778-1790`, `:1813`, `:1885-1888`, and any
    other test the compiler or a failure points to.
  - New `StoreTests` case `pendingGivesWayToOxdsQueueWhileTheSendIsInFlight`:
    after `send`, `chat.pending(queued: live.queued)` is the prompt; after a
    `prompt_queued` update with `"p1"` and before the reply, it is nil; after
    the reply `{message_id: "p1"}`, `sent?.messageID == "p1"` and it is still
    nil.
- Builds: `make mac` and `make ios` compile `TranscriptView` (build only).
- Not run: `make mac-ui`, `apple/iOS/test.py`, `apple/macOS/test.py`, by the
  user's instruction; no UI test source names the changed API. `make live`:
  how Ox drives Claude Code does not change, and the live tests already read
  `session/send`'s reply ID and send none.

## Implementation plan

1. `internal/server/methods.go`: remove `promptParams.MessageID`,
   `userPrompt.messageID`, and the `isID` case in `checkPrompt`. In
   `createSession`, add `messageID := newID()`; `answer` replies
   `struct{ SessionID string \`json:"session_id"\`; MessageID string
   \`json:"message_id"\` }`; `first` uses `messageID`. Update `createSession`'s
   comment to say the answer carries both IDs.
2. `internal/server/session.go`: `sendPrompt` uses `newID()` for the input;
   remove "A prompt without a message ID gets a generated one." Remove the
   `cmp` import if unused.
3. `internal/server/id.go`: remove `isID` and `maxIDLength`; change `newID`'s
   comment only if it mentions clients.
4. Server tests, as listed.
5. `apple/Sources/OxKit/Chat.swift`: `Outgoing`, `Sent`, `ChatRequest`, `Chat`
   as in Decisions; remove `base58`, `newID`, `encodeID`. Update the comments
   on `Outgoing`, `ChatRequest`, and `Chat` to match.
6. `apple/Sources/OxKit/Attachment.swift`: `id = UUID().uuidString`.
7. `apple/Sources/OxKit/Wire.swift`: as in Decisions.
8. `apple/Sources/OxKit/Store.swift`: as in Decisions. Update the comments on
   `applyToChat`, `failRequests`, `applyChatReply`, and `applyCreationReply`.
9. `apple/Sources/Ox/TranscriptView.swift`: as in Decisions.
10. `apple/Tests/OxKitTests`: as listed.
11. Docs, as below; `make docs`.

Exclusions: no change to `internal/agent`, the harnesses, MCP tools
(`send_message` and the creation tools already assign IDs), `scripts/hero.py`,
the UI test sources, or any requirement. No validation of unknown request
fields.

## Requirement changes

None.

## Documentation updates

- `docs/protocol.md`:
  - The `message_id` row (`:35`): the identifier the daemon assigns each prompt
    and message, returned by `session/create` and `session/send` for a prompt,
    and included in updates for prompts and messages.
  - `session/create`: returns `session_id` and the first prompt's
    `message_id`; takes the prompt's `text` and `images`; remove the
    `message_id` parameter row; the example result is
    `{"session_id":"session-id","message_id":"prompt-id"}`.
  - `session/send`: returns the `message_id` the daemon assigns the prompt;
    remove the client-chosen ID and the malformed-`message_id` sentence.
- `docs/architecture.md` ("Chat"):
  - **One request per session**: a send's and a creation's prompt lives in its
    request.
  - **Outgoing prompt**: the prompt is pending in its request until the reply
    names its `message_id`, then held as sent under that ID; the transcript
    shows it as pending until oxd's queue shows an input while it is in
    flight, or its ID once sent; `prompt` and `prompt_cancelled` match the
    sent ID.
  - The creation paragraph: the reply carries the session ID and the first
    prompt's message ID.
