# Create a session with its first prompt

## Goal

Ox.app creates a session and sends its first prompt in two requests:
`session/create` records a parked session with no prompt, and only after its
reply does `session/send` carry the prompt. A first prompt `oxd` refuses, such
as `/model sonnet` or one over 1 MiB, is refused only after the session and its
worktree exist (#260), and a lost reply leaves a session without the prompt it
was made for (#289).

The cause is ownership. A top-level creation runs as several phases (admit,
make the worktree, launch, store, publish) with `Server.mu` dropped between
them, and between admission and publication it belongs to no state owner: no
request can see it, so a duplicate ID, a workspace removed meanwhile, and a
shutdown each need their own answer at publication. A client-chosen
`session_id` and `"existing":true` exist only to retry across that gap.

After the change, `session/create` carries the first prompt, and `oxd` checks
it before anything exists. Admission is one step under `Server.mu`: `oxd`
assigns the session's ID, stores the session, answers the request with the ID,
and publishes the session. From then on the session is an ordinary member,
owned by its goroutine, whose first operation starts it, making its worktree if
it has one, and hands it the prompt. The prompt's fate arrives as ordinary
updates. Making a worktree becomes part of starting a session, as restoring
one already is. Nothing runs outside an owner, so no interleaving is left to
answer, and clients never choose session IDs.

Resolves #289 and #260.

## Related code

- `internal/server/methods.go` — `createSession`, `sendSession`, `getWorkspace`.
- `internal/server/create.go` — `createTopLevel`, `admitSessionLocked`,
  `existingLocked`, `storeSession`, `abandonWorktree`, `publishLocked`,
  `launch`, `discardUnpublished`, `addChild`.
- `internal/server/session.go` — `sendPrompt`, `acceptMessage`, `startForInput`,
  `start`, `runDirectory`, `update` (deletes a dropped prompt's images, tells a
  dropped message's sender), `tellDropped`.
- `internal/server/worktree.go` — `addWorktree` (today's creation),
  `restoreWorktree` (start's restore, which falls back to the workspace when the
  branch is gone), `worktreeBranch`, `physicalPath`.
- `internal/server/title.go` — `labelFrom`, `generateTitle`.
- `internal/server/mcp.go` — `createTopLevelSession`, which shares
  `createTopLevel`.
- `internal/server/server.go` — `Close` waits for `s.creations`.
- `internal/server/conn.go` — each connection's one outgoing FIFO.
- `apple/Sources/OxKit/NewSession.swift` — `NewSession.sessionID`.
- `apple/Sources/OxKit/Store.swift` — `openNewSession` (mints the draft's ID,
  `:827`), `editNewSession` (re-keys the chat, `:841-845`), `create`,
  `applyCreationReply`, `recover`, `recoverIfCreated`, `failRequests`,
  `applyToChat`, `applyEvent`, `applyReply`'s listing branch.
- `apple/Sources/OxKit/Wire.swift`, `Chat.swift` — `Creation`, the
  `session/create` reply, `ChatRequest.create`.
- `apple/Sources/Ox/TranscriptView.swift`, `Commands.swift` — read
  `draft.sessionID`.

## Decisions

- **Checks before admission.** `session/create` refuses, before it stores
  anything: malformed params, a setting `harness/list` does not offer, and the
  prompt, through the shared `checkPrompt` (blank, `message_id`, 1 MiB, images,
  the harness's `CheckPrompt`). With `worktree`, it reads the workspace's
  `repository`: its path within a git repository that has a commit
  (`rev-parse --show-prefix`, `rev-parse --verify HEAD`), and the physical
  worktrees directory through `physicalPath`. These reads change nothing, so a
  refusal has nothing to undo. `workspace/get` answers `repository` with the
  same function, so Ox.app offers a worktree exactly where `session/create`
  accepts one.
- **Admission is creation.** Under `Server.mu`, in one critical section,
  `createTopLevel`:
  1. refuses a closed daemon or a missing workspace;
  2. assigns `newID()` and sets the directory: for a worktree, the root is
     `<physical worktrees>/<session ID>` and the directory is the root joined
     with the repository path;
  3. stores the row and builds the session with its label;
  4. queues the request's answer;
  5. publishes the session (`session/created`) and starts its goroutine;
  6. posts the session's first operation, which hands it its first input:
     `sendPrompt` for `session/create`, `acceptMessage` for
     `create_top_level_session`.

  The answer is queued before the broadcast on the requester's own FIFO, so a
  client learns the ID before any event about the session. An answer means
  "admitted". `session/create` answers `{session_id}`.
  `create_top_level_session` answers its result (`session_id`, `directory`,
  `worktree`) at admission too, and its first message's fate reaches the
  caller as any message's does.
  - No phase runs outside an owner. A duplicate ID cannot occur, since `oxd`
    assigns every ID. `workspace/remove` refuses a workspace that has the
    session, since it is a member. `Close` ends it like any member, after its
    first operation.
  - Removed: `session/create`'s `session_id`, `"existing":true`, `created`'s
    `Existing`, `existingLocked`'s role in creation, `abandonWorktree`,
    `s.creations`, the publication-time checks, and `createTopLevel`'s use of
    `launch` and `discardUnpublished`. `addChild` keeps `launch` and
    `discardUnpublished`: a child is made on its parent's goroutine, which owns
    it throughout.
- **A first start that fails drops the input.** The first operation's input
  has no request waiting on it. When the start fails synchronously (a harness
  that cannot be launched, a worktree that cannot be made), the first
  operation records `prompt_cancelled` for the input (its `message_id`, text,
  images, and `from`) and `exited` with the error, through `sess.update`.
  - `update` deletes the prompt's stored images and tells a dropped message's
    sender, as for any drop.
  - A start that fails later drops the input through the agent, as now.
  - Either way the session stays listed and parked, its transcript shows why,
    and the next send starts it again.
  - A failure of the first operation's `Send` after the start (an agent that
    has already exited) is recorded the same way.
- **Starting makes the worktree.** `runDirectory` ensures a worktree session's
  folder on every start:
  - When the folder is present, it is used.
  - When it is gone, the worktree is made again from its branch, as now.
  - When the branch is gone too, it is made on a new branch `ox/<name>` from
    the workspace's `HEAD`. A new session's first start takes this case.

  This replaces today's fallback to the workspace directory. `addWorktree`'s
  checkout, its checks, and its `.worktreeinclude` copying become that last
  case. A failure removes whatever it made and fails the start. The start runs
  on the session's goroutine, holding `worktreeGit`, as restoring does today.
- **Labels.** The session is built with `firstLine` from the prompt, so
  `session/created` carries the label, and titling starts once it is
  published. `labelFrom` then finds the label set and does nothing.
- **Ox.app's draft.** `NewSession` loses `sessionID`.
  - The draft's chat and text live under one key,
    `NewSession.chatKey = "new-session"`. Its `-` is outside base58, so no
    session ID can equal it, and changing the workspace moves nothing.
  - `create` takes the outgoing prompt as now and sends `session/create` with
    it. The chat request stays `.create`, and the reply decodes as
    `.created(sessionID)`.
  - On that reply, `applyCreationReply` moves the draft's chat and text to the
    session ID, with the outgoing prompt, images, and any image loads. It ends
    the draft, and selects the session if the draft is shown. The outgoing
    prompt then settles through `applyToChat` and the transcript's reconcile,
    as a sent prompt does: `prompt` ends it, and `prompt_cancelled` returns it
    to the session's composer.
  - A refusal returns the prompt to the draft with the error.
  - A lost connection returns it to the draft with `lost connection to oxd`,
    as now. A session that was created anyway is listed like any session, and
    nothing ties it to the draft.
  - `recover`, `recoverIfCreated`, the listing and `session/created` checks for
    the draft's ID, the `existing` case, the re-keying in `editNewSession`, and
    the "check this session's settings" error go.
- **Requirements.**
  - **Creating a session:** one request carries the prompt, and no path sends
    it again.
  - **Failed creation:** changes, as below. A refused prompt or setting, or a
    workspace that cannot have a worktree, makes nothing.
  - **Setting commands**, **Prompt size limit:** the refused text stays in the
    draft.
  - **Actions show at once:** the session is listed and opened as soon as it
    is admitted.
  - **Creation keeps the user's view:** the reply selects the session only if
    the draft is shown.
  - **Lost creation reply**, **Worktrees**, **Working directory**,
    **Stopping oxd:** change, as below.
  - **Failed startup**, **Ur sessions**, **Message delivery:** a failed first
    start drops the prompt or message with the reason, and the text returns to
    the composer it was sent from. The draft's composer has become the
    session's by then. A message's sender is told.
  - **Session labels:** `session/created` carries the first line, and titling
    starts at once.
  - **Independent sessions:** a session's first start runs on its own
    goroutine.
- **Construction.**
  - Every listed top-level session was admitted with its first input posted
    to its own goroutine, and that input is either held by the agent or
    recorded as dropped.
  - No creation state exists outside a member.
  - The draft's chat key cannot name a session.
  - `repository` is decided by one function for both the offer and the
    request.
- **Ownership.**
  - A session's goroutine owns its start, including the worktree.
  - `Close` posts `end`, which runs after a first start in progress, so a stop
    waits for a worktree being made and then parks the session with it.
- **Claude Code.** No new assumption: the first input reaches a just-started
  process exactly as a child's first message does.

## Partial implementation in the worktree

- Survives:
  - `promptParams`, `userPrompt`, `checkPrompt`, and `sendPrompt(userPrompt)`.
  - `launch` and `discardUnpublished`, now for `addChild` alone. Keep
    `discardUnpublished` ending the session.
  - `TestLifecycle`'s `createTop` taking a message ID, and its history check of
    the first prompt.
- Superseded:
  - `createTopLevel`'s required `first` and its call to `launch`; replace them
    with admission and the posted first operation.
  - `createParams`' `sessionID` argument goes.
  - `labelFrom`'s member-only broadcast: revert it.
  - `TestLifecycle`'s `create` expectations for the top-level paths with
    `launchFails` and `firstMessageRefused`, as below.

## Check your assumptions

None.

## Test plan

- Refusals before admission make nothing (server):
  - `TestClaudeRefusesSettingCommandsBeforeStarting` sends `session/create`
    with `/model sonnet`. It asserts `-32602`, no `session/created`, an empty
    `workspace/list`, and no start.
  - `TestSendPromptSizeCountsDecodedBytes` adds the size cases through
    `session/create`.
  - `TestWorktreeCreationFails` keeps the rows `repository` refuses (not a
    repository, empty repository), with no session listed and nothing left.
  - `TestSettingsValidation` drops the malformed-`session_id` case.
- Admission order (server): a test on one connection asserts the
  `session/create` answer precedes `session/created` and every update for the
  session.
- A failed first start drops the input (server):
  - `TestWorktreeCreationFails` turns its other rows (untracked folder,
    worktrees inside the repository, unreadable include file, unreadable
    listed file, copy through a symlink) into these assertions: the answer is
    `{session_id}`; `prompt_cancelled` with the sent `message_id` and `exited`
    with the reason follow; the session is listed and parked; `nothingLeft`
    holds; a `session/send` fails its start the same way.
  - `TestLifecycle`'s `create`: for both `session/create` paths and both
    `create_top_level_session` paths, `launchFails` and `firstMessageRefused`
    answer success and leave the session listed, stored, and parked, with its
    first input dropped and the reason recorded. A tool caller receives the
    drop notice. `create_session` keeps leaving nothing. Success keeps the
    partial work's first-prompt check.
- Admission ownership (server):
  - `TestWorktreeWorkspaceRemovedDuringCheckout` becomes
    `TestWorkspaceWithAStartingSessionIsNotRemoved`. With the checkout held by
    `gitGate`, `workspace/remove` answers `workspace has sessions`, and the
    session then holds its prompt.
  - `TestWorktreeCloseDuringCheckout` asserts that `Close` returns after the
    checkout and leaves the session stored with its worktree.
  - `TestWorktreeCreationsWithOneID`, `TestWorktreeCreationsInTwoWorkspaces`,
    and `TestRepeatSessionCreation` go: their states cannot occur.
- Starting makes a missing worktree (server):
  - The restore tests (`TestWorktreeDeleteAfterRemovedByHand`,
    `TestWorktreeArchive`, and the case where the branch is gone) assert that a
    session whose folder and branch are gone starts in a new worktree on
    `ox/<name>` from `HEAD`.
  - `TestWorktreeSession` asserts that a new session's first start made its
    worktree at `<worktrees>/<session ID>`.
- Labels (server): `TestSessionLabel`'s `create` takes the prompt. The
  image-only session is labeled with its ID's start. `"\u0085\nActual
  title\nmore"` is labeled `Actual title` in `session/created`, titling is
  asked once, and no `session/labeled` precedes the title.
- `workspace/get` (server): an empty repository answers `repository: false`.
- Ox.app (`StoreTests`):
  - The draft's chat is keyed by `NewSession.chatKey`, which a workspace
    change keeps (`changingTheWorkspaceAsksAgainWithANewID` and
    `anAttachmentInFlightFollowsTheDraftToItsNewWorkspace` lose their ID
    assertions).
  - `session/create` carries `message_id`, `text`, images, and no
    `session_id` (`outsideARepositoryNoWorktreeIsOfferedOrSent`,
    `firstPromptWaitsForTheImageToBeVisible`).
  - `creationSendsThePromptAndOpensTheSession` becomes
    `creationCarriesThePromptAndOpensTheSession`: the reply moves the text,
    images, and outgoing prompt to its session ID and selects it, with no
    `session/send`, and a later `prompt` update ends the outgoing prompt.
  - An image load in flight follows the move
    (`anImageStartedDuringCreationReachesTheNewSessionWithoutSendingAgain`).
  - A `prompt_cancelled` after the reply returns the prompt to the session's
    composer (replaces `aRefusedFirstSendReturnsTheTextToTheSession`).
  - A refusal keeps the draft (`aRefusedCreationReturnsThePromptToTheDraft`).
  - A lost reply keeps the draft with the text and the lost-connection error.
    A listing or `session/created` that holds the new session leaves the draft
    as it is (`aLostCreationReplyRecoversOnceOxdShowsTheSession` becomes
    `aLostCreationReplyKeepsTheDraft`).
  - `creationKeepsASelectionMadeMeanwhile` keeps the selection.
  - `anExistingSessionOpensWithThePromptUnsent` goes.
- Ox.app (`WireTests`): `Creation` encodes the prompt fields without
  `session_id`; the `session/create` reply decodes its `session_id`.
- Mac UI: `NewSessionTests` and `ComposerTests`, and `SidebarTests` for
  worktree fixtures.
  - `testAFailedCreationKeepsThePrompt` uses a Claude model (spec `claude`)
    and sends `/model sonnet`.
  - `testOffersAWorktreeInARepository` gains a case: a repository without a
    commit offers no worktree.
- iPhone UI: `apple/iOS/test.py`.
- Live: `TestLive` and `TestLiveUr`, whose creation helpers take the first
  prompt.

## Implementation plan

1. `internal/server/worktree.go`:
   - Add `repository(workspace, worktrees)`, which returns the repository path
     and the physical worktrees directory, or git's reason.
   - Fold `addWorktree` into the start path: `restoreWorktree` makes a new
     branch from `HEAD` and the worktree when the branch is gone, copying
     `.worktreeinclude` and removing what it made on failure.
   - `runDirectory` (`session.go`) drops the workspace fallback.
2. `internal/server/create.go`:
   - `createTopLevel(workspaceID, record, worktree, answer func(created),
     first func(*session) agent.Input)` admits, stores, calls `answer`,
     publishes, starts the goroutine, and posts the first operation.
   - The first operation hands the input over through `sendPrompt` or
     `acceptMessage` and, on error, records `prompt_cancelled` and `exited`.
     `first` builds the input, and one first operation delivers it, so both
     callers share the drop.
   - Remove `abandonWorktree`, `existingLocked`'s creation use,
     `createTopLevel`'s `launch`, and `created.Existing`.
3. `internal/server/methods.go`:
   - `createSession` drops `session_id`, runs the checks before admission, and
     builds the record with the label.
   - `getWorkspace` uses `repository`.
4. `internal/server/mcp.go`: `createTopLevelSession` responds from `answer`.
5. `internal/server/server.go`: remove `s.creations`; `Close` ends every
   member.
6. `internal/server/title.go`: revert `labelFrom`. `createTopLevel` starts
   titling once it publishes a session built with a label.
7. Server tests, as listed. Every `session/create` in
   `internal/server/*_test.go`, `cmd/oxd/main_test.go`, and
   `cmd/ox-mcp/main_test.go` carries a first prompt, drops `session_id`, and
   folds the `session/send` that followed it. A test that needs a parked
   session that never ran adds it to the store before opening the server.
8. `apple/Sources/OxKit`:
   - `NewSession` loses `sessionID` and gains `chatKey`.
   - `Store`: `openNewSession` and `editNewSession` without IDs; `create`;
     `applyCreationReply` moves the chat on `.created(sessionID)`; remove
     `recover`, `recoverIfCreated`, and the draft-ID checks in `applyEvent` and
     the listing reply.
   - `Wire`: `Creation` without `sessionID`, with the `Outgoing` and the
     prompt encoding shared with `session/send`; `Reply.created` carries the
     session ID.
   - `apple/Sources/Ox`: `TranscriptView` and `Commands` use
     `NewSession.chatKey`.
9. `apple/Tests/OxKitTests`: as listed.
10. `apple/macOS/test.py`: `add_session` sends `text`; `SessionSpec.prompt`
    becomes a required `String`; `ComposerTests` and `NewSessionTests` as
    listed.
11. `apple/iOS/test.py`: oxd gets `OPENROUTER_API_KEY=stand-in` and
    `-ur-endpoint` on a local port reserved and closed, as `host, port` is.
    The fixture session is created with a prompt and its turn fails locally.
12. `internal/server/live_test.go`: the creation helpers take the first
    prompt.
13. Docs, as listed below; `make docs`.

## Requirement changes

- **Changed: Failed creation.**
  - Old: "If creating a session fails, its text, images, and settings stay
    where the user wrote them, with the error, and the user can submit again."
  - New: "**Failed creation.** If Ox refuses a new session, such as for its
    prompt or its settings, no session is made, and its text, images, and
    settings stay where the user wrote them, with the error, and the user can
    submit again. A session that is made but cannot start shows why, and its
    prompt returns to that session's composer."
- **Changed: Lost creation reply.**
  - Old: "If Ox.app loses the reply to a creation but the session exists, it
    opens the session with the prompt unsent and asks the user to review its
    settings and send."
  - New: "**Lost creation reply.** If Ox.app loses the reply to a creation, the
    prompt's text and images stay where the user wrote them, with the error; a
    session created anyway shows in the session list like any other."
- **Changed: Worktrees.**
  - Old: "Before sending, in a workspace that is in a git repository, the user
    can choose to run a new session in its own git worktree or in the
    workspace directory; in any other workspace, a new session runs in the
    workspace directory. Ox makes the worktree outside the repository, on a new
    branch from the workspace's current commit, holding the committed files and
    the ignored files the repository's `.worktreeinclude` lists, and runs the
    session in the worktree's copy of the workspace directory; if it cannot make
    the worktree or copy a listed file, creation fails with the reason and
    leaves no worktree or branch behind."
  - New: "**Worktrees.** Before sending, in a workspace that is in a git
    repository with a commit, the user can choose to run a new session in its
    own git worktree or in the workspace directory; in any other workspace, a
    new session runs in the workspace directory. Ox makes the worktree when the
    session first starts, outside the repository, on a new branch from the
    workspace's current commit, holding the committed files and the ignored
    files the repository's `.worktreeinclude` lists, and runs the session in
    the worktree's copy of the workspace directory. If it cannot make the
    worktree or copy a listed file, it leaves no worktree or branch behind, the
    session does not start, its transcript shows why, and the prompt returns to
    its composer; the next send tries again."
- **Changed: Working directory.**
  - Old: "Claude works in the session's directory: the workspace directory, its
    copy in the session's worktree, or for a child session, the directory it
    was created in. When a session that works in a worktree starts and the
    worktree's folder is gone, Ox makes the worktree again from its branch,
    with the files `.worktreeinclude` lists, or, when the branch is gone too,
    runs the session in the workspace directory; the conversation continues
    either way. Any other session whose directory no longer exists refuses to
    start, and says so."
  - New: "**Working directory.** Claude works in the session's directory: the
    workspace directory, its copy in the session's worktree, or for a child
    session, the directory it was created in. When a session that works in a
    worktree starts and the worktree's folder is gone, Ox makes the worktree
    again from its branch, or, when the branch is gone too, on a new branch
    from the workspace's current commit, with the files `.worktreeinclude`
    lists; the conversation continues either way. Any other session whose
    directory no longer exists refuses to start, and says so."
- **Changed: Stopping oxd.**
  - Old: "Stopping `oxd` stops every Claude process and Ur command it runs, and
    undoes a worktree it is still making; a second stop request ends it at
    once, which can leave that worktree and its branch behind."
  - New: "**Stopping oxd.** Stopping `oxd` stops every Claude process and Ur
    command it runs, once any worktree a starting session is making is made; a
    second stop request ends it at once, which can leave that worktree half
    made."

## Documentation updates

- `docs/protocol.md`:
  - `session/create`:
    - Takes the first prompt's `message_id`, `text`, and `images`, with
      `session/send`'s checks, and no `session_id`.
    - Refuses before it records anything.
    - Answers `{session_id}` at admission, before `session/created`.
    - Starts the session, making its worktree. A start that fails drops the
      prompt with `prompt_cancelled` and reports why with `exited`, and the
      session remains.
    - Remove the repeat and `"existing":true` paragraph and the worktree-race
      paragraph.
    - The worktree refusals move to `workspace/get`'s `repository` and the
      start errors.
    - The example carries `text`.
  - `workspace/get`: `repository` requires a commit.
  - "Workspaces and sessions": the session ID is always the daemon's; a session
    starts with its first prompt or message; a worktree is made at a session's
    start.
  - The `session_id` row: assigned by the daemon. The `message_id` row:
    chosen by the client in `session/create` or `session/send`.
  - The `session/created` row: every top-level session is published at
    admission, before its first start.
  - `create_top_level_session`: answers at admission; a start that fails drops
    the message and tells the caller, and the session remains. Remove the
    launch and worktree refusals that no longer occur.
  - The settings section: "usually after the next `session/send`" becomes
    "after the request that starts the process".
  - `session/send`'s worktree restore: a gone branch gets a new branch.
- `docs/architecture.md`:
  - The worktree **Creation** steps: admission is creation; starting makes the
    worktree; `Close` has no creations to wait for.
  - **Started sessions**.
  - The Ox.app creation paragraph: the draft key, the reply moving the chat,
    and the outgoing prompt settling like a send's.
