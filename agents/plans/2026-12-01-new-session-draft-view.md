# Start a new session from an empty session view

## Goal

Ox.app starts a session from a modal sheet with a five-row form. Replace the
sheet with a draft shown in the detail pane: the session view with an empty
transcript, titled New Session with its workspace, and the session composer
beneath it, with the model, effort, and permission mode menus and, in a
repository, a worktree toggle. Sending shows the prompt in the transcript at
once, and the view becomes the new session when oxd creates it. Selecting a
session leaves the draft; New Session brings it back. The draft has no sidebar
row.

## Related code

- `macos/Sources/OxKit/NewSession.swift` — `NewSession` (session ID, form,
  repository, phase) and `NewSessionForm` (settings, worktree, text, images).
- `macos/Sources/OxKit/Store.swift:471-605` — open, edit, cancel, attach,
  create, and settle the sheet; `applyReply` (`:828`) matches the creation
  request after the chat requests; `failRequests` (`:807`); `applyEvent`
  `workspaceRemoved` (`:940`) and `sessionCreated` (`:946`); `select` (`:210`).
- `macos/Sources/OxKit/Chat.swift` — `Chat`, `ChatRequest`, `take`, `restore`:
  the draft, outgoing prompt, and one request in flight a session's composer
  shows.
- `macos/Sources/Ox/NewSessionView.swift` — the sheet, deleted.
- `macos/Sources/Ox/ComposerView.swift` — the composer, taking a `Session`;
  `SettingsMenus` reads `Store.settingMenus`.
- `macos/Sources/Ox/TranscriptView.swift:1-80` — `DetailView`: title, content
  by `Store.transcript`, composer inset, image drop.
- `macos/Sources/Ox/OxApp.swift` — the toolbar button and the `.sheet`.
- `macos/Sources/Ox/Commands.swift` — New Session…, and the Session menu acting
  on `store.selection`.
- `macos/Sources/Ox/SidebarView.swift:56` — a workspace's New Session….
- `macos/Tests/OxKitTests/StoreTests.swift:974-1260` — the sheet's tests and
  helpers `openSheet`, `type`, `attachToSheet`, `creating`.
- `macos/Tests/OxKitTests/NewSessionTests.swift` — the form's tests.

## Decisions

- **The draft is shown exactly when nothing is selected and a draft exists.**
  `Store.shownNewSession` is `selection == nil ? newSession : nil`, derived, so
  no flag can disagree with the selection. New Session makes the draft if there
  is none and selects nil; selecting a session leaves the draft in
  `Store.newSession`. Deleting the selected session selects nil, so a kept
  draft shows there instead of No Session Selected.
- **The draft's text lives in its chat.** The draft's session ID is the ID the
  creation sends, so its text, images, error, and outgoing prompt live in
  `chats[newSession.sessionID]`, and the composer's existing calls (`chat`,
  `setDraft`, `attach`, `detach`) work on it unchanged. `NewSessionForm` keeps
  only the workspace, harness, model, effort, permission mode, and worktree;
  `text`, `images`, and `blank` go, with `attachToNewSession` and
  `detachFromNewSession`. A workspace change gives the draft a new session ID
  (as now) and moves its chat to the new key.
- **The creation is the draft chat's request.** `ChatRequest` gains
  `.create(RequestID)`. `create` takes the chat's draft into `outgoing` with
  `Chat.take`, sends `session/create`, and sets the request. `NewSession.Phase`
  and its `from` go: creating is `chat.request != nil`, and the error is
  `chat.error`. A reply reaches `applyChatReply` through the existing chat
  lookup, which hands a `.create` to `applyCreationReply`; the separate
  `.creating` branch in `applyReply` goes.
  - **Success:** `session/send` carries the same `Outgoing`, so the message ID
    the draft showed is the one oxd takes; the request becomes `.send`;
    `newSession` becomes nil. If the draft is still shown (`selection == nil`),
    the store selects the session with an empty `Transcript` as the loading
    view's `previous`, so the view keeps the pending prompt and composer until
    `session/get` answers. `select` gains a `previous: Transcript? = nil`
    parameter for this.
  - **Refusal:** `restore` returns the prompt to the draft, with the error.
  - **`existing: true`, and a lost reply recovered by a listing or
    `session/created`:** the prompt returns to the draft (as `failRequests`
    already did for the lost reply), the chat gets `check this session's
    settings, then send`, `newSession` becomes nil, and the session is selected
    only if the draft is shown.
  - **`.closed`:** `failRequests` restores a `.create` as it does a `.send`.
- **Send on the draft creates.** `canSend(id)` and `send(id)` answer for the
  draft's ID with `canCreate` and `create`, so the composer, Return, and the
  Session menu's Send use one rule. `canCreate` is: link up, no request in
  flight, `chat.sendable`, repository known. `isWorking`, `canStop`, `front`,
  and `settingMenus` already answer false or empty for an ID not in the listing.
- **New Session.** `canNewSession` drops `newSession == nil`: it needs the
  catalog and a shown workspace. `openNewSession(workspace:)` makes the draft in
  `workspace`, else the selected session's, else the first, when there is none;
  with a draft, it keeps the draft, and moves it to `workspace` when one is
  given, it differs, and no creation is in flight. It then selects nil.
  `cancelNewSession` goes: leaving is selecting a session.
- **Workspace removal.** `workspace/removed`, or a listing without the draft's
  workspace, removes `newSession` and its chat, as the sheet closed before.
- **Views.**
  - `ComposerView` takes the session ID instead of a `Session`, and its settings
    row as a view: `SettingsMenus` for a session, and for the draft a
    `NewSessionMenus` in `ComposerView.swift` holding the model menu grouped by
    harness (the sheet's `ModelChoice` picker), effort (disabled under two
    choices), permission mode, and, when `offersWorktree`, a Worktree toggle,
    styled as `SettingsMenus` (`.menu`, labels hidden, `fixedSize`), and
    disabled while creating.
  - `DetailView` shows the draft when `store.shownNewSession` is set: a
    `TranscriptView` of an empty `Transcript` with the chat's `outgoing` as
    `pending`; the composer keyed by the draft's session ID with `.id(...)`,
    so the editor takes focus each time the draft appears; image drops
    attached to the draft's chat; title `New Session` and subtitle the
    workspace path. The workspace picker is the title's menu
    (`toolbarTitleMenu`), disabled while creating. If `make dev` shows no menu
    affordance on the title, the picker goes in a `ToolbarItem(placement:
    .navigation)` as a menu-style picker instead.
  - The Session menu acts on `store.selection ?? store.shownNewSession?.sessionID`.
  - `OxApp.swift` drops the `.sheet`; `NewSessionView.swift` is deleted.
- **Requirements.**
  - *New-session defaults* and *New-session choices* hold through
    `NewSessionForm` and `choose`, unchanged.
  - *Worktrees*: the toggle shows only once oxd reports a repository, and
    `create` sends a worktree only then, as now.
  - *Creating a session*: one `session/create`, then one `session/send` of the
    `Outgoing` taken at Create, sent only on that reply.
  - *Creation keeps the user's view*: success and recovery select the session
    only while the draft is shown.
  - *Failed creation*: refusal and `.closed` restore the text and images to
    the draft's chat with the error. The settings stay in the form, and the
    draft stays until the user sends again, including after they leave it and
    come back.
  - *Lost creation reply*: the session holds the prompt unsent with the review
    error, and opens if the draft is shown.
  - *Only the user sends*: a draft is sent only on Send or Return.
- **Construction.**
  - Draft shown ⇔ `selection == nil && newSession != nil`, derived once in
    `shownNewSession`.
  - The prompt being created exists once, as the chat's `outgoing`, from Create
    through the harness taking it. No copy sits in the form.
  - Creating ⇔ the chat's request is `.create`. Nothing beside it records the
    phase.
- **Ownership.** No new state. `ChatRequest.create` replaces
  `NewSession.Phase.creating` and its selection, and the draft's chat replaces
  the form's text and images. The draft's chat ends when the creation succeeds
  (it becomes the session's chat) or the workspace goes. Race: a workspace
  change is refused while a creation is in flight, so the chat never moves
  under a request.

## Check your assumptions

1. **A workspace's New Session… preselects that workspace, and you can still
   change it.** Kept.
   - **Plan:** Choosing New Session… from a workspace's menu opens the draft in
     that workspace. The title's workspace menu still works there, as it does
     for ⌘N and the toolbar button.
   - **Alternative:** Lock the workspace when you start from its menu. That
     means the draft has to remember where it was opened from, and a restored
     draft would stay locked until you discard it.
2. **A creation that finishes after you leave the draft stays in the sidebar.**
   Kept.
   - **Plan:** If you send and then click another session, the new session
     appears in the sidebar and does not take you to it. This covers a lost
     reply too: the session holds your prompt unsent, with the request to check
     its settings, when you open it.
   - **Alternative:** Open the recovered session even after you left, as the
     sheet did. That pulls you away from the session you chose.

## Test plan

All in `macos/Tests/OxKitTests` (Ox.app layer), through `make mac-test`.

- Helpers in `StoreTests.swift`: `openSheet` becomes `openDraft`, typing
  through `store.setDraft(draftID, …)`; `attachToSheet` attaches through
  `store.attach(draftID, …)`; `type` goes.
- `outsideARepositoryNoWorktreeIsOfferedOrSent`: `canSend(draftID)` tracks
  `canCreate`; `send(draftID)` sends `session/create`; `shownNewSession` is the
  draft after `openNewSession`.
- `creationSendsThePromptAndOpensTheSession`: during the creation, the chat's
  `outgoing` holds the text and images and the draft is empty; `session/send`
  carries the same message ID; afterwards `selection` is the session and
  `transcript` is loading with an empty `previous`.
- `creationKeepsASelectionMadeMeanwhile`: unchanged in intent; also asserts the
  draft is gone.
- `aRefusedCreationKeepsTheSheetAndItsID` → `aRefusedCreationReturnsThePromptToTheDraft`:
  the chat's draft, images, and error; the same session ID on retry.
- `anExistingSessionOpensWithThePromptUnsent`,
  `aLostCreationReplyRecoversOnceOxdShowsTheSession`,
  `aRefusedFirstSendReturnsTheTextToTheSession`: read the chat instead of the
  form.
- New, `leavingTheDraftKeepsIt`: type, select a session (`shownNewSession` is
  nil, the draft is kept), `openNewSession()` shows the same session ID and
  text without a new `workspace/get`; `openNewSession(workspace: "other")`
  moves it, with a new ID, a new `workspace/get`, and the text under the new
  ID. No existing test reaches a draft that outlives being hidden.
- `creationKeepsASelectionMadeMeanwhile` also covers the lost-reply variant:
  a recovery after the user left does not change the selection.
- `removingTheSheetsWorkspaceClosesIt` and
  `aListingWithoutTheSheetsWorkspaceClosesIt`: renamed for the draft; also
  assert its chat is gone.
- `NewSessionTests.defaultsFillTheForm`: drop the `blank` check.

## Implementation plan

1. `Chat.swift`: add `ChatRequest.create(RequestID)` and its `id`.
2. `NewSession.swift`: drop `Phase`, `creating`, `error`, and the form's
   `text`, `images`, and `blank`; update the comments for the draft.
3. `Store.swift`: `shownNewSession`; `select(_:previous:)`; `canNewSession`,
   `openNewSession`, `editNewSession` (moving the chat), `canCreate`,
   `create`, `canSend`/`send` for the draft, `applyChatReply` handing off
   `.create`, `applyCreationReply`, `recover`, `recoverIfCreated`,
   `failRequests`, the listing and `workspaceRemoved` cleanup; delete
   `cancelNewSession`, `attachToNewSession`, `detachFromNewSession`, and the
   `.creating` branch of `applyReply`. Update the class comment.
4. `ComposerView.swift`: take the session ID and a settings row; add
   `NewSessionMenus`.
5. `TranscriptView.swift`: the draft in `DetailView`, with its title, title
   menu, composer, and drop.
6. `OxApp.swift`: drop the `.sheet` and its comment mention; `Commands.swift`:
   the Session menu's target. Delete `NewSessionView.swift`.
7. Tests as above; run `make mac-test`, and look at the draft, a send in a
   repository workspace, and leaving and restoring the draft through `make dev`.
8. Docs below.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md`, "macOS app": the Store bullet's "the new-session
  sheet" becomes the new-session draft; the Reconnect bullet's "with the sheet
  still waiting on it" becomes the draft; the Chat section's `ChatRequest` list
  adds the creation, and its lifetime adds the draft's chat ending with its
  workspace; the `Store.newSession` paragraphs are rewritten for the draft
  (shown when nothing is selected, its chat, the creation as its request,
  selection only while shown); "Menu commands" updates `canNewSession` and
  `canCreate`, and says the menu acts on the draft when it is shown.
- `AGENTS.md` source map: remove `NewSessionView.swift`; describe
  `NewSession.swift` as the new-session draft's settings.
