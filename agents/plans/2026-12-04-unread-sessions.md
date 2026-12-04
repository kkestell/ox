# Unread sessions

## Goal

A session whose turn has ended looks the same in the sidebar as one that has
been idle for an hour, and once parked, the same as any other parked session.
After this change, `oxd` keeps a read position for each session. A session the
user drives is unread when a turn has ended after that position. The sidebar
marks it on Mac and iPhone beside its idle or parked status, through parking
and restarts. Opening it on either device clears the mark on both. On Mac, a
turn that ends while Ox.app is not in front posts a notification. Clicking the
notification opens the session, and the notification is withdrawn once the
session is read.

## Related code

- `internal/server/history.go` — `history.record` writes each recorded update
  to the store. It will return the update's history position.
- `internal/store/store.go` — the `events` table. Its `id` (INTEGER PRIMARY
  KEY) is the history position. Also `Workspaces()`, which loads each
  session's record at startup.
- `internal/server/session.go` — `update` records each update and broadcasts it
  under `Server.mu`, where it also sets the published `state`. The session
  goroutine owns history.
- `internal/server/report.go` — `report` treats `result` and `exited` as the
  end of a turn. `reportsToLocked` gives the session a turn's result goes to:
  nil for a session with no parent and no creator, or whose creator was
  deleted.
- `internal/server/methods.go` — `sessionInfo`/`infoLocked` (the wire form in
  `workspace/list` and `session/created`) and `handle`'s method switch.
- `apple/Sources/OxKit/Store.swift` — `applyEvent`, `notify` and
  `withdrawNotices` (approval notices), `frontmost`, `select`, and the
  transcript reply.
- `apple/Sources/OxKit/Wire.swift` — `Session`, the `Event` decoding, and
  requests.
- `apple/Sources/Ox/Notifier.swift` — `AppNotifier`, which posts and withdraws
  notices by identifier.
- `apple/Sources/Ox/SidebarView.swift` — `statusDot` and the accessibility
  `status`.
- `apple/Sources/Ox/iOSApp.swift` — the scene phase that starts and suspends the
  store.

## Decisions

- **History position.** A position is the `events.id` of a recorded update.
  Positions only grow within a session, because SQLite gives a new row the
  table's largest rowid plus one. A *finished turn* is a recorded `result`
  (successful or `is_error`) or `exited`. These are the same two updates that
  end a turn for reports. Turns Claude starts itself count too.
- **Who is user-driven.** A session is user-driven when
  `s.reportsToLocked(sess) == nil`: the session's results go to no other
  session. A child never qualifies, because its parent cannot be deleted while
  it exists. A top-level session another session started qualifies only once
  its creator has been deleted, from then on, which matches where its reports
  go. Deleting a creator announces nothing. The started session's mark appears
  with its next turn, or in the next `workspace/list`.
- **Unread is derived, in one place.** `sess.unreadLocked()` returns
  `sess.finished` when the session is user-driven and
  `sess.finished > sess.read`, and 0 otherwise. `infoLocked` uses it for the
  listing. Every change to `finished` or `read` compares it before and after,
  and on a change broadcasts `session/unread` (`session_id`, `unread`: the
  position) or `session/read` (`session_id`), in the same critical section.
  Nothing stores an unread flag.
- **`session/mark_read`.** The request takes `session_id` and `through`, a
  positive integer, checked at the boundary. The client sends the `unread`
  position it holds, never "now". On the session goroutine, `through` is
  clamped to `finished`, and the read position only moves forward. A turn that
  ends while the request is in flight has a larger position, so it stays
  unread. The reply is queued on the goroutine after any broadcast. If storing
  the position fails, the failure is logged and the in-memory position still
  advances (Database failures). The request works on archived sessions and is
  a no-op on sessions that are not user-driven.
- **Persistence.** A new table, `reads (session_id PRIMARY KEY REFERENCES
  sessions ON DELETE CASCADE, position INTEGER NOT NULL)`, is upserted only
  forward. `Workspaces()` loads `Read` (0 without a row) and `Finished`
  (`max(id)` of the session's `result`/`exited` events, 0 for none) into
  `store.Session`. `newSession` copies both. This scans each session's events
  at startup, as `UserPrompts` already does.
- **Upgrade.** When `Open` finds no `reads` table, it creates the table and
  seeds each session's row with its largest event id, so sessions from before
  the change start out read. (Product question 3.)
- **Ox.app marks what the user sees.** A session is *seen* while it is the
  selection, its transcript is `.live`, and `frontmost` is true. On Mac,
  `frontmost` already means the main window is key. On iPhone, `iOSApp` sets it
  from `scenePhase == .active`. `Store.markSeen()` sends `session/mark_read`
  with the selection's listed `unread` when the session is seen and no
  identical request is in flight. It runs after a `session/unread` event, a
  `workspace/list` reply, a transcript reply, and any change to `frontmost`. A
  `session/unread` event always follows the turn's `result`/`exited` update on
  the stream, and a `session/get` reply includes every update before it. So
  when the transcript is live, it already shows the turn at the listed
  position. The worker confirms with an iPhone screenshot that returning to the
  sidebar on iPhone clears the selection. If it does not, the iPhone's seen
  condition also requires the detail column to be shown.
- **The mark shows at once.** `Store.isUnread(id)` is the listed `unread`,
  except while a `session/mark_read` for that same position is in flight (the
  client's own fact). So opening a session clears its mark without waiting for
  `session/read`. A refused or lost request ends the in-flight entry and logs.
  The next listing or event decides again.
- **Notices.** `Notice` gets a key in place of `approvalID`:
  `NoticeKey.approval(id)` or `.turn(sessionID)`. `Notifier.withdraw` takes the
  key, and `notified` maps keys to sessions. A live `session/unread` event
  posts `.turn` when the notifier exists and `frontmost` is false. The title is
  the session's label and the body is "Turn ended". Each session has one
  identifier, so a later turn replaces the earlier notice. `session/read`,
  `session/destroyed`, and a listing that shows the session read withdraw it.
  The listing reply's existing withdrawal of approval notices whose session no
  longer `requires_action` applies to `.approval` keys only. Unread sessions in
  a listing or on reconnect post nothing. iPhone has no notifier.
- **Sidebar.** For an unread session, the row shows a filled accent-colored dot
  in the trailing column, before the pin, and the accessibility value gains
  ", Unread". The status dot is unchanged, so idle or parked still shows beside
  the mark.
- **Requirements.**
  - *Session status* and *Showing archived sessions* hold: the mark is an
    addition, and archived sessions can carry it.
  - *Surviving restarts*: the read position and history are stored, and unread
    is derived from them after a restart.
  - *Lost connection*: an in-flight mark fails with the link, and the
    reconnect's listing re-runs `markSeen`.
  - *Live updates*: both events reach every connection, and a second client's
    read clears the mark through `session/read`.
  - *Notifications*: changed as below.
  - *Only the user sends*: holds, because `session/mark_read` sends no prompt
    or message.
- **Construction.** One rule (`unreadLocked`) decides unread. The read position
  never exceeds `finished` and never decreases, both enforced in `markRead`.
  The client never stores an unread flag of its own beyond the in-flight
  request.
- **Ownership.** `finished` and `read` are new fields on `session`, owned by the
  session goroutine and written only there under `Server.mu`. The goroutine
  reads them without the lock; `infoLocked` reads them with it, as `state` is
  handled. `update` sets `finished` from the position `history.record` returns
  for `result`/`exited`, inside the lock it already takes, after the
  `session/update` broadcast. Cleanup: the `reads` row cascades with the
  session. Race: a mark-read against a turn ending is ordered by the goroutine
  and resolved by the clamp and positions. A record that fails to store
  returns no position and changes nothing.

## Check your assumptions

1. **Notifications while Ox.app is in front.**
   - **Plan:** A finished turn notifies only while Ox.app is not the front app
     (or its main window is not key). When Ox.app is in front showing another
     session, only the sidebar mark appears.
   - **Alternative:** Use the approval rule: notify unless the session is the
     one open in the front window. The user would also get a banner for every
     finished turn of another session while working in Ox.app.
2. **Sessions another session started.**
   - **Plan:** A top-level session started by another session never shows
     unread or notifies, because its turns are reported to the session that
     started it. Once that session is deleted, its later turns do show unread.
   - **Alternative:** Mark and notify for every top-level session. The user
     would get marks and banners for orchestration sessions an agent is already
     handling, often many per task.
3. **Sessions from before the update.**
   - **Plan:** Sessions that exist when this ships start out read. This takes a
     one-time seeding step when the database first gains read positions.
   - **Alternative:** No seeding step. Every existing session with a past turn,
     archived ones included, shows unread once, and the user opens each to
     clear it.

## Test plan

- **Store** (`internal/store/store_test.go`, new `TestReads`): `AddEvent`
  returns increasing positions. `SetRead` only moves forward. `Workspaces()`
  returns `Read` and `Finished` from `result`/`exited` events only. Opening a
  database created without a `reads` table seeds each session's position at its
  largest event id. No existing store test touches read positions.
- **Server** (`internal/server/mcp_test.go`, new `TestUnread`, fake harness;
  needs both a user session and `attach` for children and started sessions,
  which no existing test sets up together):
  - A user session's turn emits `session/unread` with a position after its
    `result`, and `workspace/list` shows `unread`.
  - `session/mark_read` with that position emits `session/read`, and the
    listing drops `unread`.
  - A second turn, then `session/mark_read` with the first position, stays
    unread and emits no `session/read` (the in-flight race).
  - `through` beyond `finished` does not pre-read the next turn.
  - Missing or non-positive `through` is refused with `-32602`.
  - A child's turn, and a `create_top_level_session` session's turn, emit no
    `session/unread`, and their listing has no `unread`.
  - After the creator is deleted, the started session's next turn emits
    `session/unread`.
  - A new server on the same store lists the unread session as unread and the
    read one as read.
  - A fake turn that ends with `exited` counts as finished.
- **Ox.app logic** (`apple/Tests/OxKitTests/StoreTests.swift`, beside
  `approvalsNotifyWhenTheUserIsElsewhere`):
  - A `session/unread` event marks the session, and `isUnread` is true.
  - Selected, live, and frontmost: the store sends one `session/mark_read`
    with the position, and `isUnread` is false while it is in flight.
  - Not frontmost: no mark-read, and a `.turn` notice posts. Making the window
    key then sends the mark-read.
  - `session/read` clears the mark and withdraws the notice.
  - A listing with the session read withdraws its notice, and approval notices
    for idle sessions withdraw as before.
  - Unread sessions in a listing post no notice.
  - A lost connection drops the in-flight mark, and the next listing re-sends
    it.
  - Existing approval-notice tests move to `NoticeKey`.
- **Wire** (`apple/Tests/OxKitTests/WireTests.swift`): decode `unread` on a
  listed session and in `session/created`. Decode `session/unread` and
  `session/read`. Encode `session/mark_read`.
- **Look at Ox.app**: a screenshot on Mac and on the iPhone simulator of a
  stand-in `oxd` (as `scripts/hero.py` does) listing an unread idle session, an
  unread parked session, and a read one. Confirm on iPhone that returning to
  the sidebar clears the selection.

## Implementation plan

1. `internal/store/store.go`:
   - `AddEvent` returns the new row's id.
   - Add the `reads` table, with the seed when `Open` finds no `reads` table.
   - Add `SetRead(sessionID, position)`, which upserts with
     `position = max(position, excluded.position)`.
   - Add `Read` and `Finished` to `Session`, loaded in `Workspaces()`.
2. `internal/server/history.go`: `record` and `append` return the position, or
   0 when not recorded or on failure.
3. `internal/server/session.go`:
   - Add the `finished` and `read` fields, set from the record in
     `newSession`.
   - Add `unreadLocked`.
   - In `update`, set `finished` for `result`/`exited` and broadcast a change
     after the `session/update` broadcast.
   - Add `markRead(through)`.
4. `internal/server/methods.go`:
   - Add `Unread int64 \`json:"unread,omitempty"\`` to `sessionInfo`, filled by
     `unreadLocked`.
   - Route `session/mark_read`, validate `through`, and post `markRead`,
     replying `{}`.
5. Server and store tests above.
6. `apple/Sources/OxKit/Wire.swift`:
   - Add `Session.unread: Int64?`.
   - Add events `.sessionUnread(String, Int64)` and `.sessionRead(String)`.
   - Add the `session/mark_read` request with a `.done` reply.
7. `apple/Sources/OxKit/Store.swift`:
   - Add `NoticeKey`, re-key `Notice`, `Notifier`, and `notified`, and limit
     the approval withdrawal to `.approval`.
   - Add the in-flight mark, `markSeen`, and `isUnread`, with the event and
     reply handling and the `frontmost` `didSet`.
   - Update the `frontmost` comment to cover iPhone.
8. `apple/Sources/Ox/Notifier.swift`: the identifier comes from `NoticeKey`, and
   `withdraw` takes the key.
9. `apple/Sources/Ox/iOSApp.swift`: set `store.frontmost` from the scene phase.
10. `apple/Sources/Ox/SidebarView.swift`: the unread dot and the ", Unread"
    accessibility value.
11. OxKit tests above, then the screenshots.
12. Docs and requirements below.

## Requirement changes

- **Added** (under Session list, after Session status):
  **Unread sessions.** When a turn ends, finished or failed, in a session that
  does not report to another session, the session list marks it unread beside
  its status. The mark stays until the user has the session on screen in Ox.app
  on Mac or iPhone. The mark lasts through parking, archiving, and `oxd`
  restarts. Reading the session on one device clears it on the other. A turn
  that ends after the user last had the session on screen stays unread.
- **Changed:** Notifications.
  - Old: "On Mac, a tool permission request or question that arrives while
    Ox.app runs notifies the user, unless it belongs to the session open in the
    frontmost Ox.app. Requests already pending when Ox.app opens or reconnects,
    and requests of archived sessions, do not notify, and a request notifies
    once. A notice is withdrawn when its request is answered or withdrawn, and
    clicking it opens its session."
  - New: "On Mac, a tool permission request or question that arrives while
    Ox.app runs notifies the user, unless it belongs to the session open in the
    frontmost Ox.app. Requests already pending when Ox.app opens or reconnects,
    and requests of archived sessions, do not notify, and a request notifies
    once. A notice is withdrawn when its request is answered or withdrawn. A
    turn that leaves a session unread notifies the user while Ox.app is not in
    front, replacing that session's earlier notice. Sessions already unread
    when Ox.app opens or reconnects do not notify. This notice is withdrawn
    once the session is read on either device. Clicking any notice opens its
    session."

## Documentation updates

- `docs/protocol.md`:
  - Add "history position" to the identifier table.
  - Add `unread` to `workspace/list`'s session fields and to `session/created`'s
    params.
  - Add a `session/mark_read` method section.
  - Add `session/unread` and `session/read` rows to Workspace and session
    events.
- `docs/architecture.md`:
  - In the ownership table, add the read position and latest finished turn to
    the session goroutine's row.
  - In Lifecycle, persistence, and parking, note that read positions are
    stored.
  - Under Notifications, cover turn notices and the `.turn` key.
  - In the Store bullet, add the in-flight mark-read.
