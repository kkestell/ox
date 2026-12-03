# Create sessions and manage workspaces and sessions in Ox.app

## Goal

Ox.app is about to become Ox's only UI, but it can only read and answer
sessions that already exist. Port the web client's essentials: create a session
(workspace, harness, model, effort, permission mode, worktree on or off, first
prompt); add and remove workspaces; archive, unarchive, delete, pin, and unpin
sessions. File browsing, Changes, pull requests, and image attachments stay
out.

The web client learns whether a workspace can have worktrees from
`workspace/list_changes`, which a later change deletes. `oxd` gains one method,
`workspace/get`, that reports whether a workspace's directory is in a Git
repository. Every other method the app needs exists. The app keeps the web
client's two requests for a creation (`session/create`, then `session/send`),
so it shares the defects #289 and #260 record; it changes with them when `oxd`
carries the first prompt in the creation.

## Related code

- `internal/server/methods.go` — `handle` dispatches methods; `createWorkspace`,
  `listWorkspaces`, `removeWorkspace`, `createSession` sit beside where
  `workspace/get` goes. `s.workspace(id)` (`server.go`) looks a workspace up
  under `s.mu`.
- `internal/server/worktree.go` — `git()` runs git and returns a `*gitError` on
  failure; `addWorktree` starts with `git rev-parse` in the workspace, the same
  check `workspace/get` makes.
- `internal/server/worktree_test.go` — `gitRepo`, `addWorkspace`,
  `TestWorktreeSession` (a workspace in a repository),
  `TestWorktreeCreationFails` (the `plain` workspace outside one).
- `macos/Sources/OxKit/Wire.swift` — `Request`, `ReplyKind`, `Reply`, `Catalog`
  (no `defaults` yet).
- `macos/Sources/OxKit/Store.swift` — owner of the listing, catalog, selection,
  chats, and every request in flight; `start` reissues requests on a new
  connection; `applyReply` routes replies by request ID; `failRequests` fails
  everything on `.closed`; `applyEvent` already applies `workspace/created`,
  `workspace/removed`, `session/created`, `session/destroyed`,
  `session/archived`/`unarchived`, `session/pinned`/`unpinned`.
- `macos/Sources/OxKit/Chat.swift` — `take`, `restore`, `reconcile` carry a
  prompt through `session/send`; `newMessageID` makes the base58 ID `oxd` also
  takes as a `session_id`.
- `macos/Sources/OxKit/Sidebar.swift` — `sidebarTree` drops archived sessions;
  `sidebarOrder` feeds Previous and Next Session.
- `macos/Sources/Ox/SidebarView.swift`, `OxApp.swift` (`ContentView`),
  `Commands.swift` (Session menu), `TranscriptView.swift` (`DetailView` hides
  the composer for an archived session), `ComposerView.swift` (Return to send,
  `composing` input-method check).
- `cmd/ox/web/src/sessionControl.ts` (`create`), `NewSessionView.tsx`,
  `App.tsx` (recovery of an unconfirmed creation), `Sidebar.tsx`
  (`archiveBlocked`, `sessionItems`) — the behavior being ported.
- `macos/Tests/OxKitTests/StoreTests.swift` (`Harness`, `Peer`),
  `SidebarTests.swift`, `WireTests.swift`, `ChatTests.swift`,
  `Fixtures/harness.jsonl` (already carries `defaults`).

## Decisions

- **Git detection.** `workspace/get` takes `workspace_id` and returns
  `{"repository": true|false}`: whether `git -C <path> rev-parse
  --show-toplevel` succeeds, the first check `addWorktree` makes. Any git
  failure, including git missing or the directory gone, is `false`, since no
  worktree can be made then. An unknown workspace is `-32001` `workspace not
  found`, as elsewhere. The handler reads the path under `s.mu`, releases it,
  then runs git, so no other request waits on git. A repository without a
  commit reports `true`, and creation fails with git's reason, as the Worktrees
  requirement allows. The answer is read when the sheet asks, so a `git init`
  after the workspace was added shows the next time. This keeps the requirement
  Worktrees as written: the app offers the choice only in a repository. A
  `repository` field in `workspace/list` instead would run git under `s.mu` for
  every workspace on every listing and go stale until a reconnect.
- **Requirements.** The app holds Adding a workspace, Removing a workspace,
  Session order, Session status (archived rows marked), Pinning sessions, Menus,
  New-session defaults, New-session choices, Worktrees, Creating a session,
  Creation keeps the user's view, Failed creation, Lost creation reply, Blank
  prompts, Enter to send, Deleting a session, Archiving a session, Archived
  sessions, Showing archived sessions, Database failures, Actions show at once,
  Every request settles, Lost connection, and Every page in sync. Archiving idle
  sessions is `oxd`'s; the app already shows its `session/archived` events.
  Through the request lifecycle:
  - *In flight.* Delete and Remove Workspace hide their target at once (Actions
    show at once). Archive, unarchive, pin, unpin, and Add Workspace show their
    result from `oxd`'s event, which `oxd` queues before the reply. A target
    with an action in flight offers no other action. The sheet disables its
    fields, Create, and Cancel while `session/create` is in flight.
  - *Refused.* A hidden target returns, and an alert shows `oxd`'s message. A
    refused creation keeps the sheet open with its text, settings, and the
    error.
  - *Reply lost / reconnect.* `failRequests` ends every action and fails the
    creation with `lost connection to oxd`; the next connection's
    `workspace/list` restores what stands. If the listing, or a
    `session/created` event, holds the sheet's session ID while no creation is
    in flight, the creation reached `oxd`: the app closes the sheet and opens
    the session with the prompt unsent and the chat error `check this session's
    settings, then send` (Lost creation reply). A retry that gets
    `"existing":true` does the same.
  - *Second client.* Another window or client acting on the same target shows
    through events; `oxd` refuses what no longer applies, shown in the alert. A
    `workspace/removed` for the sheet's workspace closes the sheet.
  - *Creation keeps the user's view.* The creation records the selection when
    it is sent, and its success selects the new session only if the selection
    is still that one (a notification click can change it under the sheet).
  - *Archived and selected.* Archiving the selected session keeps it selected
    and shown; the detail shows an Unarchive button where the composer was
    (Archived sessions: "can be unarchived from it").
- **Settings.** `session/create` carries exactly the sheet's `harness`,
  `model`, `effort` (omitted when empty), and `permission_mode`, and `worktree:
  true` only when the user chose it and `workspace/get` reported a repository.
  `oxd` refuses any value the catalog does not offer, shown in the sheet.
- **Settling.** No new timer. Each new request ends by its reply or by
  `failRequests`. `workspace/get` is reissued by `start` while the sheet still
  waits on it. Create waits on the `workspace/get` answer, which comes in
  milliseconds; a worktree creation or a destroy can take seconds, and the sheet
  or the hidden row shows the wait.
- **Construction.**
  - `Store.newSession: NewSession?` exists exactly while the sheet is open.
    `NewSession` holds `sessionID`, `form: NewSessionForm`, `repository:
    Repository`, and `phase: Phase`.
  - `Phase` is `.editing(error: String?)` or `.creating(RequestID, from:
    String?)`, the selection when sent. An error and a creation in flight cannot
    coexist.
  - `Repository` is `.unknown(RequestID?)` (nil while the link is down) or
    `.known(Bool)`. The sheet shows the Worktree toggle only for `.known(true)`;
    Create needs `.known`. The sent `worktree` is `form.worktree && repository
    == .known(true)`, decided in one place, `Store.create`.
  - `NewSessionForm` holds `workspaceID`, `harness`, `model`, `effort`,
    `permissionMode`, `worktree` (starts `true`, as on the web), and `text`. Its
    initializer takes `Catalog.defaults`. `choose(harness:model:in:)` is the one
    way to change the model: it keeps the effort when the new model offers it,
    else takes its first effort, else empty (Effort across models). Permission
    mode survives a harness change. `harness` and `model` are
    `public private(set)` so no caller skips the rule.
  - The view edits the form only through `Store.editNewSession(_:)`, which does
    nothing while creating. When the edit changes `workspaceID`, the store picks
    a new `sessionID` (an ID used in one workspace is refused in another) and
    sends `workspace/get` for the new workspace; a reply to an earlier probe no
    longer matches `.unknown(id)` and is ignored.
  - `Store.actions: [RequestID: ListAction]` holds the sidebar requests in
    flight. `ListAction` is `.archive(String)`, `.unarchive(String)`,
    `.pin(String)`, `.unpin(String)`, `.destroy(String)`, `.addWorkspace`,
    `.removeWorkspace(String)`. Only the reply and `failRequests` remove an
    entry, so a request in flight always has one. `busy(target)` and the hidden
    IDs (`.destroy`, `.removeWorkspace` targets) derive from it.
  - Availability is one function each in `Store`, read by the context menus,
    the Session menu, the toolbar, and the detail's Unarchive button. Every one
    needs the link up and the target not busy:
    - `canArchive`: unarchived, and it and every session beneath it `idle`,
      `background`, or `parked`.
    - `canUnarchive`: archived, its parent not archived.
    - `canPin`: top-level. Pin or Unpin by `pinned`.
    - `canDestroy`: no child sessions in the listing.
    - `canRemoveWorkspace`: no sessions in the listing, archived included.
    - `canAddWorkspace`.
    - `canNewSession`: the catalog is loaded and a workspace exists.
    - `canCreate`: the sheet is editing, the text is not blank, and the
      repository is known.
  - `Store.confirmation: Confirmation?`, `.destroy(String)` or
    `.removeWorkspace(String)`, is the question waiting on the user. The
    context menu and the Session menu both set it, and the window shows one
    dialog for it. `confirm()` re-reads availability before it sends.
- **Ownership.** All new state is in memory, owned by `Store` on the main
  actor, and gone with the app.
  - `newSession`: needed for a creation form that survives a refusal; its races
    are the create reply against Cancel (Cancel is disabled while creating) and
    a removed workspace; it ends on success, recovery, Cancel, or the
    workspace's removal.
  - `actions`: needed to hide and disable targets in flight; settled by the
    reply or `failRequests`.
  - `showArchived: Set<String>` of workspace IDs: needed to reach archived
    sessions; lasts until the app quits, like `collapsed`.
  - `failure: String?`: the alert's message, cleared when the user dismisses it.
  - `confirmation`: cleared by its answer.
- **Creating.** On `session/create` success with `existing` absent, the store
  puts the text in a new `Chat` for the session, takes it, sends `session/send`
  with its message ID, records `.send` as the chat's request, clears
  `newSession`, and selects the session when the selection is unchanged. It
  does not wait for the transcript: the session is new and parked, and the
  existing reply handling reconciles the outgoing prompt. A refused send
  returns the text to that chat's draft with the error through `Chat.restore`.
- **Trust boundaries.** None changed. `workspace/get` reads only a registered
  workspace's path, over oxd's existing socket. Add Workspace sends the path of
  a folder the user chose in the system open panel.
- **macOS patterns.**
  - New session: a `square.and.pencil` toolbar button (Mail, Notes) and File ▸
    New Session… (⌘N), opening a sheet in the selected session's workspace or
    the first one; the workspace header's menu opens it in that workspace. The
    sheet is a grouped `Form`: Workspace, Model (one pop-up with a section per
    harness, by harness ID), Effort (disabled with fewer than two, as in the
    composer), Permission Mode, Worktree toggle (only in a repository), and the
    prompt editor; Cancel and Create at the bottom, Create the default action.
    In the editor, Return creates and Shift+Return starts a line, with the
    composer's input-method check shared.
  - Add Workspace: File ▸ Add Workspace… and a `plus` button at the sidebar's
    bottom (Xcode's navigator), opening the system folder panel (`fileImporter`
    with `.folder`).
  - Workspace header context menu: New Session…, Show Archived Sessions (a
    checkmark item), a divider, Remove Workspace… with a confirmation dialog
    noting the directory stays on disk.
  - Session context menu, via `List`'s `contextMenu(forSelectionType:)` (Mail):
    Pin or Unpin (top-level only), Archive or Unarchive, a divider, Delete…
    with a destructive confirmation dialog. Archive and Unarchive ask nothing.
    The Session menu has the same items for the selection, with Archive ⌃⌘A
    and Delete… ⌘⌫ (Mail).
  - Archived rows: the `archivebox` symbol in place of the status symbol,
    secondary label color.
  - Errors: a standard alert with the message and OK.
  - Icon-only buttons carry an accessibility label and `help`, no visible text.

## Check your assumptions

1. **New sessions are composed in a sheet, not as drafts in the sidebar.**
   - **Plan:** New Session opens a sheet over the window. Cancel discards what
     was typed; a refused creation keeps the sheet open with the text, settings,
     and error. The sidebar holds no drafts, and nothing typed for a new session
     survives quitting the app. This is the standard Mac compose pattern and
     leaves the sidebar and selection alone.
   - **Alternative:** A draft per workspace in the sidebar, as on the web, so
     text survives leaving it and quitting. It costs a second kind of selection
     (session or draft), a draft store saved to disk, and a larger sidebar.
   - Requirement changes: removes **Drafts in the sidebar**; changes **Unsent
     text** and **Failed creation** (text below).
2. **Unavailable menu items are dimmed without a reason.**
   - **Plan:** A disabled Archive, Delete, Remove Workspace, or Pin is dimmed,
     as in other Mac apps, whose menus have no place for a reason. When Ox
     refuses an action the app offered, the alert says why.
   - **Alternative:** Leave each item enabled and answer a click with an alert
     giving the reason. It costs a click and an alert for what the app already
     knows.
   - Requirement changes: **Menus** and **Removing a workspace** (text below).
3. **One model pop-up, grouped by harness, without filtering by part of a
   name.**
   - **Plan:** The sheet has one Model pop-up listing every harness's models in
     sections; typing the first letters of a name jumps to it, as in any Mac
     pop-up.
   - **Alternative:** A searchable list that matches part of a model or harness
     name, as on the web. It costs a custom popover control instead of a
     standard one.
   - Requirement change: **New-session choices** (text below).

## Test plan

- `workspace/get` reports `true` for a workspace in a repository's subfolder —
  server, `TestWorktreeSession`, on its `repo/sub` workspace. It reports
  `false` for a directory outside any repository — `TestWorktreeCreationFails`,
  on its `plain` workspace. An unknown `workspace_id` returns `workspace not
  found` — same test.
- Request lines for `workspace/create`, `workspace/remove`, `workspace/get`,
  `session/create` (`effort` omitted when empty, `worktree` only when true),
  `session/archive`, `session/unarchive`, `session/pin`, `session/unpin`,
  `session/destroy`, with the parameters `docs/protocol.md` names; replies
  `.created(existing:)` and `.repository(Bool)` decode; `harness/list` decodes
  `defaults` from `harness.jsonl` — `WireTests`.
- `NewSessionForm`: defaults fill it; choosing a model keeps the effort it
  offers, else takes its first, else empty; permission mode survives a harness
  change — new `NewSessionTests`, a value type with no connection, which no
  existing suite covers.
- `StoreTests`, in the `Harness`/`Peer` setup:
  - Opening the sheet sends `workspace/get`; `false` hides the worktree choice
    and the creation sends no `worktree`; `true` with the toggle on sends
    `worktree: true`; changing the workspace sends a new probe and a new
    session ID, and the earlier probe's reply is ignored; Create is unavailable
    until the probe answers and for blank text.
  - Creation: `session/create` then `session/send` with the typed text and one
    message ID; the sheet clears and the new session is selected; with the
    selection changed while creating, it stays put.
  - A refused creation keeps text, settings, session ID, and the error; a retry
    reuses the ID.
  - `"existing":true` opens the session with the text as its draft, the review
    error, and no `session/send`.
  - Lost connection while creating shows `lost connection to oxd` in the sheet;
    a new connection whose listing holds the session ID recovers as for
    `existing`; one that does not leaves the sheet open. A probe pending at the
    drop is reissued on the next connection.
  - A refused first send returns the text to the new session's draft.
  - `workspace/removed` for the sheet's workspace closes it.
  - Each availability rule: a family with a running child, an archived parent,
    a session with children, a workspace with an archived session, the link
    down, a target busy.
  - Each action's request line; a refusal shows the alert and clears the busy
    mark; destroy and workspace removal hide the target in flight and restore it
    on refusal; `failRequests` clears every action and raises the alert;
    `confirm()` after the target became unavailable sends nothing.
- `sidebarTree` and `sidebarOrder` include a shown workspace's archived
  sessions in place and leave out hidden IDs — `SidebarTests`.
- By hand, with Ox.app against `make dev`'s `oxd`: create in a repository with
  and without a worktree and in a folder outside one, add and remove a
  workspace, each session action from both menus, both confirmation dialogs,
  the Unarchive button, and an alert on a refusal. The SwiftUI layer has no
  unit tests, as today.

## Implementation plan

1. `internal/server/methods.go`: `workspace/get` in `handle` and its handler,
   as Decisions describes. Tests in `worktree_test.go`.
2. `Wire.swift`: `Request` cases `workspaceCreate(path:)`,
   `workspaceRemove(String)`, `workspaceGet(String)`, `sessionCreate(...)`,
   `sessionArchive`, `sessionUnarchive`, `sessionPin`, `sessionUnpin`,
   `sessionDestroy`; `ReplyKind.created` and `.repository`, with
   `Reply.created(existing: Bool)` and `Reply.repository(Bool)`; the rest reply
   `.done`. `Catalog.defaults` as a `Defaults` struct (`harness`, `model`,
   `effort`, `permissionMode`). Tests in `WireTests`.
3. `Chat.swift`: rename `newMessageID` to `newID`, used for session IDs too;
   update `ChatTests`.
4. New `OxKit/NewSession.swift`: `NewSession`, `NewSessionForm`, `Phase`,
   `Repository`, and the model choice rule. Tests in new `NewSessionTests`.
5. `Store.swift`: `newSession`, `actions`, `showArchived`, `failure`,
   `confirmation`; `openNewSession(workspace:)`, `editNewSession`,
   `cancelNewSession`, `create`; the `can…` functions; `archive`, `unarchive`,
   `pin`, `unpin`, `askToDestroy`, `askToRemoveWorkspace`, `confirm`,
   `addWorkspace(path:)`, `toggleShowArchived`, `dismissFailure`; reply routing
   for creation, probe, and actions; recovery from the listing and
   `session/created`; `start` reissues a pending probe; `failRequests` and the
   `workspace/removed` case extended. Tests in `StoreTests`.
6. `Sidebar.swift`: `sidebarTree` and `sidebarOrder` take the workspaces whose
   archived sessions show and the hidden IDs; the store passes its own. Tests in
   `SidebarTests`.
7. `SidebarView.swift`: header and session context menus, archived row symbol,
   the bottom Add Workspace button beside the reconnecting notice.
8. New `Ox/NewSessionView.swift`: the sheet. `ComposerView.swift`: move
   `composing` to a shared helper the sheet uses. `TranscriptView.swift`: the
   Unarchive button for an archived session. `OxApp.swift`: the sheet, folder
   importer, alert, confirmation dialog, and toolbar button. `Commands.swift`:
   New Session… and Add Workspace… in File, and the session actions in Session.
9. Documentation, below.

## Requirement changes

Each holds for the web client too, so they land with this change.

- **Removed:** Drafts in the sidebar. New sessions are composed in a sheet, and
  nothing typed for one outlasts the sheet.
- **Changed:** Unsent text. Old: "Unsent text, in a session or in a workspace's
  new-session draft, and an approval's unsent answers survive switching views
  and reconnecting; a question form stays on the question the user left it on.
  Reloading the page discards them, except what a draft keeps (see Drafts in
  the sidebar), and removing a workspace discards its draft." New: "Unsent text
  in a session and an approval's unsent answers survive switching views and
  reconnecting; a question form stays on the question the user left it on.
  Reloading the page discards them."
- **Changed:** Failed creation. Old: "If creating a session fails, its text and
  images return to the draft with its settings and the error, with a way back
  to the draft's chat from any other view, and the user can submit again." New:
  "If creating a session fails, its text and settings stay where the user wrote
  them, with the error, and the user can submit again."
- **Changed:** Menus. Old: "Sessions, drafts, workspaces, and files and folders
  in the file tree each have a menu of actions; an unavailable action says
  why." New: "Sessions, workspaces, and files and folders in the file tree each
  have a menu of actions; an unavailable action cannot be chosen."
- **Changed:** Removing a workspace. Old: "A workspace can be removed only when
  it has no sessions, archived ones included; otherwise Ox says why it cannot
  be removed. Removing it asks first, and leaves the directory on disk." New:
  "A workspace can be removed only when it has no sessions, archived ones
  included. Removing it asks first, and leaves the directory on disk."
- **Changed:** New-session choices. Old: "Before sending, the user can pick any
  offered harness, model, effort, and permission mode for a new session. The
  user finds a model by typing part of its name or its harness's." New: "Before
  sending, the user can pick any offered harness, model, effort, and permission
  mode for a new session."

## Documentation updates

- `docs/protocol.md`: a `workspace/get` section under Workspace methods.
- `docs/architecture.md`, "macOS app": the store's new state (the new-session
  sheet, sidebar actions in flight, shown archived sessions, the alert, the
  confirmation) in the `Store` bullet; the sidebar paragraph's archived
  sessions; the new availability rules in "Menu commands".
- `AGENTS.md` source map: `macos/Sources/OxKit/NewSession.swift`,
  `macos/Sources/Ox/NewSessionView.swift`. It lands on `main` as Workflow says
  for `AGENTS.md`.
