# Composer, settings, and Send/Stop in Ox.app

## Goal

Ox.app (`macos/`) is read-only. Add what the web client's chat box does,
without file attachments: a composer that sends a prompt, a model and effort
menu and a permission mode menu that change the session's settings, and one
button that is Send while the session is idle and Stop while it works. The app
sends `session/send`, `session/configure`, and `session/interrupt`, and reads
`harness/list` and `session/configured`. `oxd` and the protocol do not change.

Base: the uncommitted `macos/` tree of `agents/plans/2026-11-30-native.md`.

## Related code

- `cmd/ox/web/src/sessionControl.ts` — the behavior to match: one request in
  flight per session (`Request`), `Outgoing` from the moment the prompt is taken
  until Claude takes it, it drops, or `oxd` refuses it, `restore` ahead of newly
  typed text, `canSend` / `canStop` / `canConfigure`, `reconcilePrompt`.
- `cmd/ox/web/src/SessionView.tsx` (`SettingsForm`, the Send/Stop `Show`) and
  `SettingsFields.tsx` — which controls show and when; model within the
  session's harness; a retired model still shown; configure sends `model` alone
  or `effort` alone.
- `cmd/ox/web/src/id.ts` — `newID`: 64 random bits in Bitcoin's base58, the form
  `oxd` takes for a client's `message_id` (`internal/server/id.go` `isID`).
- `docs/protocol.md` — `harness/list`, `session/send`, `session/configure`,
  `session/interrupt`, `session/get` (`model`, `effort`, `permission_mode`,
  `queued`), `session/configured`, `prompt_queued`, `prompt`, `prompt_cancelled`.
- `macos/Sources/OxKit/Wire.swift` — `Request`, `ReplyKind`, `Reply`, `Event`,
  `Snapshot`, `Session`, and `Line`, which decode by the kind recorded in
  `Connection.send`.
- `macos/Sources/OxKit/Store.swift` — owner of the link, listing, selection,
  and transcript load; applies each batch in order on the main actor.
- `macos/Sources/Ox/TranscriptView.swift` (`DetailView`) — where the composer
  goes.
- `macos/Tests/OxKitTests/StoreTests.swift`, `Support.swift` (`Peer`,
  `socketPair`) — tests drive a `Store` over a socket pair, with `Peer`
  standing in for `oxd`.

## Decisions

- **Requirements.** The app implements for its part: Only the user sends (it
  sends only on the user's Send, Return, Stop, or settings change; reconnecting
  and selecting send only `workspace/list`, `harness/list`, and `session/get`),
  Send cut off, Unsent text (per session, for the app's life), Composer after a
  send, Blank prompts, Enter to send, One prompt at a time, Stop, Setting
  commands (`oxd` refuses `/model` and `/effort`; the refusal restores the
  text), Prompt size limit (`oxd` refuses; the text returns), Settings shown
  are settings used, Pending setting changes, Setting changes keep the rest,
  When settings can change, Model within its harness, Effort across models
  (`oxd` decides; the app sends the one field the user changed), Retired
  settings, Actions show at once, Every request settles, and Lost connection.
  Not implemented: Attaching images, Attached images in the composer, and
  Approvals (a session waiting on an approval shows Stop and the working
  indicator; answering it stays in the web UI).
  Request lifecycle: in flight, the text has left the composer and shows as
  pending; its reply lost, `.closed` fails the request and returns the text; a
  reconnect reloads `session/get`, which settles an accepted prompt that the
  stream no longer shows (below); another client acting on the session arrives
  as updates and `session/configured`; parked or exited is the `parked` state,
  which takes a prompt and a settings change; `oxd` may run independent
  requests in any order, which one request slot per session rules out.
- **Settings.** The app shows `session/get`'s `model`, `effort`, and
  `permission_mode`, kept current by `session/configured`; a change in flight
  shows its requested value and a spinner; a refusal clears it and the actual
  settings show again with the error. The app never assumes a change landed;
  only `session/configured` or a new `session/get` changes the settings.
  Settings can change only while the session is `idle`, `background`, or
  `parked`, with no request in flight, the link up, and the transcript live;
  `oxd` refuses the rest, and an archived session shows no composer.
- **Settling.** Each request the app adds ends by its reply or by the
  connection's `.closed`, which fails every request in flight with "lost
  connection to oxd". `session/interrupt`'s reply arrives once the stopped turn
  ended; the Stop button stays disabled until then. `harness/list` is reissued
  on each connection and replaces the catalog whole.
- **Construction.**
  - `Chat` (`OxKit/Chat.swift`), one value per session in `Store.chats`, holds
    everything the page's `SessionControl` holds for one session:
    `draft: String`, `request: ChatRequest?`, `outgoing: Outgoing?`,
    `error: String?`. `ChatRequest` is `.send(RequestID)`,
    `.configure(RequestID, SettingsPatch)`, or `.interrupt(RequestID)`, so a
    send, a configuration, and a Stop exclude one another by type and the
    pending patch exists only while its request does. `Outgoing` is
    `{ id: String, text: String }`.
  - `Chat` has the rules, as pure methods the store calls: `take() -> Outgoing`
    (moves the draft into `outgoing` and clears it), `restore()` (puts
    `outgoing.text` ahead of the draft, joined by a newline, and clears
    `outgoing`; a no-op without one), and `reconcile(queued:, taken:)`.
    `canSend`, `canStop`, and `canConfigure` are computed in `Store` from the
    link, the live transcript, the session, and the chat; the views take the
    answers.
  - `Settings { model, effort, permissionMode }` (effort `""` when absent) is a
    field of `Transcript`, decoded from `session/get` and replaced by
    `session/configured` applied to the live transcript. It has one source,
    `oxd`; the shown value is `settings` with the pending patch laid over it.
    `Transcript` also gains `taken: Set<String>`, the `message_id`s of the
    prompts in its history and its applied `prompt` updates, which only
    `reconcile` reads.
  - `Catalog { harnesses: [String: [Model]], permissionModes: [Option] }`,
    `Model { id, name, efforts: [Option] }`, from `harness/list`, held as
    `Store.catalog: Catalog?`. `Session` gains `harness`, decoded from
    `workspace/list`, so the menus offer only the session's harness's models.
  - A sendable draft is `draft.trimmingCharacters(in: .whitespacesAndNewlines)`
    non-empty; no other client-side checks. `oxd` owns the size limit and the
    `/model` and `/effort` refusal, and its error returns the text.
- **Ownership.** `Store.chats` is the one new state, keyed by session ID, owned
  by `Store` like every other fact the views show. It exists for the web's
  Unsent text, Composer after a send, and one-request-at-a-time behavior. It
  dies with the app (the web discards on reload too) and per entry on
  `session/destroyed`. Races:
  - A request's reply matches by `RequestID` against `chat.request`; a reply
    for an ID no chat holds is ignored (a connection that closed already failed
    it).
  - `prompt` and `prompt_cancelled` updates are applied to the chat of any
    session, whether or not it is selected or loaded, as `state` is applied to
    the listing: `prompt` with `outgoing.id` clears `outgoing`;
    `prompt_cancelled` with it calls `restore()`. A `prompt_cancelled` that
    arrives before the send's reply restores at once; the success reply then
    finds no `outgoing` and does nothing, and a failure reply's `restore()` is a
    no-op. So the update and the reply can come in either order, as on the web.
  - A `session/get` reply for a session whose chat has `outgoing` and no
    request in flight reconciles it: in `queued` keeps it, in `taken` clears it,
    else `restore()`. It runs on the main actor in the same turn that installs
    the transcript, so no update can fall between.
  - `.closed` fails each chat's request: the error shows in that chat, a send's
    `outgoing` is restored. A prompt `oxd` accepted before the drop stays in
    `outgoing` (queued) and reconciles at the next `session/get`; one the
    app cannot know about is shown by the transcript, as Send cut off says.
  - Message IDs: `newMessageID()` in `OxKit` returns 8 random bytes in Bitcoin's
    base58, as `id.ts` does, so the app can match its prompt's updates. The
    send's `session/send` carries it.
- **Claude Code.** The app relies on the daemon behavior in `docs/protocol.md`
  only: the input is published before `session/send` replies, `session/interrupt`
  replies after the stopped turn, and `session/configure` replies after
  `session/configured`. No new assumption about Claude's output.
- **Trust boundaries.** Same socket, same user. The app now sends requests that
  change sessions. Every check of this change runs with
  `--socket .state/oxd.sock` against `make dev`'s `oxd`; the unit tests use a
  socket pair and no `oxd`. The user's `~/.local/state/ox/oxd.sock` is never
  dialed with a build of this change.

### Views

- `ComposerView(store:, session:)` under the transcript in `DetailView`, as a
  `safeAreaInset(edge: .bottom)` so the transcript's bottom stays its own. A
  rounded box: a growing `TextEditor` (1 to 8 lines) bound to the chat's draft;
  beneath it a row with the model menu, the effort menu, the permission mode
  menu, a `Spacer`, and the Send/Stop button. Menus are `Picker`s with
  `.pickerStyle(.menu)`; the model and effort pickers show the session's harness's
  models and the current model's efforts (an effort picker with fewer than two
  efforts is disabled); a setting the catalog no longer offers is added as an
  entry. A pending setting shows a mini `ProgressView` beside its menu.
- Send is SF Symbols `arrow.up.circle.fill`, Stop `stop.circle.fill`, one
  button in one place as in Messages and the web: Stop while `canStop` and the
  draft is blank, otherwise Send, disabled unless `canSend` and the draft is
  sendable. Return sends and Shift+Return starts a line (`onKeyPress`,
  ignoring a press while the editor has marked text, so a composing input
  method's Return does not send). Focus stays in the editor after a send.
- The chat's `error` shows above the box in red with
  `exclamationmark.triangle.fill`, until the next request. An archived
  session shows no composer.
- `Snapshot.swift` is unchanged; `--snapshot` waits as before.

## Check your assumptions

1. **Return sends the prompt.**
   - **Plan:** Return sends and Shift+Return starts a new line, as in the web
     UI and Messages. If Return while composing with an input method turns out
     to send in a live check, the plan falls back to Command+Return sends.
   - **Alternative:** Command+Return always sends and Return starts a line. No
     risk of an accidental send, but it differs from the web UI.
2. **Where the settings sit.**
   - **Plan:** Below the text, left to right: model, effort, permission mode,
     then the Send/Stop button at the right, as in the web chat box. Model and
     effort are two pop-up menus; the web has one combined picker with an
     effort slider.
   - **Alternative:** Put the settings in the window toolbar, which keeps the
     composer to text and button but hides them from the prompt they change.
3. **Archived and waiting sessions.**
   - **Plan:** An archived session shows no composer, since Ox.app cannot
     unarchive it. A session waiting for an approval shows a Stop button and
     nothing more; the approval is answered in the web UI.
   - **Alternative:** Show a disabled composer, "This session is archived", or
     add approval cards, which is a separate change.

## Test plan

All in `macos/Tests/OxKitTests`, run by `make mac-test`. Each fails before the
change.

- **Wire** (`WireTests`): `harness/list` decodes to a `Catalog`;
  `session/get` decodes `settings` and `taken`; `workspace/list` decodes a
  session's `harness`; `session/configured` decodes to an `Event`; each new
  request encodes to its protocol line, with `message_id` for a send and only the
  changed field for a configure; an RPC error on each decodes to `.failure`.
  Fixtures `harness.jsonl` and `configured.jsonl` are recorded from `make dev`'s
  `oxd` with a throwaway script, and `get.jsonl` is re-recorded with settings.
- **Chat** (`ChatTests`): `take`/`restore` order the restored text ahead of newly
  typed text; blank drafts are not sendable; `reconcile` keeps, clears, and
  restores.
- **Store** (`StoreTests`, with `Peer`):
  - a send writes `session/send` with a `message_id` and clears the draft at
    once; success leaves the prompt as pending until its `prompt` update, which
    clears it; an error reply restores the text with the error; a
    `prompt_cancelled` before the reply restores once; after it restores once;
  - the draft survives switching to another session and back, and a
    reconnect;
  - a configure shows the requested value as pending, applies on
    `session/configured`, and on an error reply shows the actual settings with
    the error; the model change sends `model` only and the effort change
    `effort` only;
  - a `session/configured` from another client changes the shown settings;
  - `.closed` with a send in flight fails it and restores the text; a prompt
    accepted before the drop reconciles on the next `session/get` as taken,
    queued, or dropped;
  - Stop is offered only while running or waiting and the draft is blank, its
    request holds Send and settings, and its reply releases them; a pending
    prompt dropped by Stop returns to the draft;
  - Send and settings are unavailable while the link is down, the transcript is
    loading, the queue is not empty, the session is archived, and, for
    settings, unless the session is idle or parked;
  - `session/destroyed` removes the chat.
- **Live checks** (not in `make mac-test`): against `make dev`'s `oxd` with
  `--socket .state/oxd.sock`, in a Haiku session created from the web UI: send
  a prompt and watch it stream; send while it works and see Stop return the
  pending text; change model, effort, and permission mode and see the web UI
  follow; test Return with an input method's composition. The check records
  what it saw in the work log.

## Implementation plan

1. `OxKit/Wire.swift`: `Settings`, `SettingsPatch`, `Catalog`, `Model`,
   `Option`; `Session.harness`; `Snapshot.settings`; `Request` cases
   `.harnessList`, `.sessionSend`, `.sessionConfigure`, `.sessionInterrupt`;
   `ReplyKind` and `Reply` cases `.catalog` and `.done`; `Event.sessionConfigured`.
2. `OxKit/Transcript.swift`: `settings`, `taken`, applied from the history and
   from `prompt` updates; `applyConfigured`.
3. `OxKit/Chat.swift` (new): `Chat`, `ChatRequest`, `Outgoing`, `newMessageID`.
4. `OxKit/Store.swift`: `catalog` and `chats`; `harness/list` on each
   connection; `send`, `configure`, `interrupt`, and `setDraft` with the
   `can…` answers; apply replies, `prompt`/`prompt_cancelled` updates, and
   `session/configured`; fail requests on `.closed`; reconcile on the
   `session/get` reply; drop the chat on `session/destroyed`.
5. `Ox/ComposerView.swift` (new) and `Ox/TranscriptView.swift` (`DetailView`).
6. Tests and fixtures above; `make mac` and `make mac-test`; the live checks.
7. `docs/architecture.md` "macOS app": the chat and the request rules.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md` ("macOS app"): `Store.chats`, the one request per
  session, the send/stop/configure flow, and the `prompt` / `prompt_cancelled`
  reconciliation, which now also gives the app's `Store` the requests it sends.
- `README.md`: no change.
