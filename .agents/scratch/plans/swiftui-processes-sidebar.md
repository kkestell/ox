# Swift apps: processes, and the session list's newer fields

Bring the Mac and iPhone apps up to the web client's behavior in two areas.
First, the `processes` inventory: listing processes, stopping one, elapsed
time, and badges. Second, every session-list and snapshot field the app now
ignores. `oxd` owns all of this state. The app decodes it, stores it in one
place, and derives everything else from there.

## What the app already handles

- `unread` in `workspace/list` and `session/created` (`Wire.swift:755-757`,
  `1221`), plus `session/unread` and `session/read` (`Wire.swift:1116-1120`,
  `Store.swift:2013-2020`). It already drives the unread mark, `mark_read`
  and turn notices. **No work needed.** The only new use of unread here is
  surfacing children (step 5).
- Settings and `pending` on the open session, from the snapshot and
  `session/configured` (`Transcript.swift:256-259`,
  `LiveTranscript.swift:31,48-53`).

## Protocol (verified)

### Session list entry (`workspace/list`, `session/created`)

`sessionInfo`, `internal/server/methods.go:486-505`, built at `:508-510`. It
is sent by `workspace/list` (`:512-531`) and `session/created`
(`create.go:130-133`). Web type: `protocol.ts:30-48`.

| Field | Wire | Server | Web |
| --- | --- | --- | --- |
| `sidebar_recency` | int64 µs, omitted when 0 | `methods.go:498`. Set from the last user message, or `created_at` for a top-level session; absent on a child before its first direct prompt (`session.go:105-109`) | `protocol.ts:44` |
| `process_starts` | `[RFC 3339]`, omitted when empty | `methods.go:502`. Start times of unfinished processes, `stopping` included (`shell.go:146-158`) | `protocol.ts:45` |
| `pending` | `{model, effort}`, omitted when none | `methods.go:503`. `publishedPending`, set with each `session/configured` (`session.go:600-615`) | `protocol.ts:41` |
| `unread` | int64 | already handled | `protocol.ts:47` |

### Live changes to those fields

- `session/update` `type: "prompt"` carries `sidebar_recency` only for a
  recorded direct user prompt (`session.go:448-452,463-467`;
  `protocol.ts:97`). Web applies it at `store.ts:677-684`.
- `session/update` `type: "processes"`:
  `{session_id, type, processes: [ShellProcess]}`. It replaces the whole
  inventory, never enters history, and holds no output (`shell.go:146-158`;
  `protocol.md:694-702`; `protocol.ts:113`). The server sets `processStarts`
  under the same lock, so the web derives `process_starts` from the update
  (`store.ts:673-676`, `processes.ts:6-7`).
- `session/configured`: `{session_id, model, effort, permission_mode,
  pending?, error?}` (`session.go:600-615`; `protocol.ts:183`). Web sets or
  clears the listed `pending` (`store.ts:660-668`).

### Snapshot (`session/get`)

`methods.go:688-707`: `processes: [processRow]` is always present, with
`pending?` beside it (`protocol.ts:73-80`).

### `ShellProcess` row

`processRow`, `shell.go:86-96`; `protocol.ts:68-72`:

| Field | Notes |
| --- | --- |
| `process_id`, `command`, `started_at` | always present |
| `description` | optional |
| `state` | `waiting` (`shell.go:285`), `background` (`:300`), `stopping` (`:368`), `exited` (`:320`), `signaled` (`:317`) |
| `finished_at` | only when `exited` or `signaled` |
| `exit_code` or `signal` | `exit_code` when `exited`, `signal` when `signaled` |
| `stopped` | true when a stop was requested before it ended (`:315`) |

### `session/stop_process`

- Params: `{session_id, process_id}`. Returns `{}` (`methods.go:137-149`).
- Idempotent once the process is stopping or finished. An unknown ID fails
  with `unknown process_id` (`shell.go:362-373`; `protocol.md:704-709`).
- It does not interrupt the turn. The following `processes` update reports
  the outcome.
- Web: `calls.ts:333-335`, failure titled "Can’t Stop Process".

### Archive and pending

The server refuses archive while any family member is not free
(`archive.go:46-48`, `hold.go:68-70`). The web counts a listed `pending` as
busy, alongside working states (`sidebar.ts:196-197`), and disables
Archive.

### Dates

The existing `JSONDecoder` `.iso8601` strategy (`Wire.swift:1044`) decodes
Go's nanosecond RFC 3339 times. I checked this with Swift 6.4:
`2026-12-18T17:45:00.123456789-06:00` parses. No custom date parsing is
needed.

## Out of scope

| Field | Why |
| --- | --- |
| `turn_started_at` (list, `state` and `prompt` updates) | Drives the transcript's elapsed-time row (`transcript.ts:45-47`). That is the separate "Transcript" punch-list item. |
| `worktree` | Drives clickable paths scoped to a checkout (`files.ts:43`), the "File viewer" item. |
| `child.name`, `child.title` | Sender and child names in the transcript (`Transcript.tsx:29-32`), the "Transcript" item. |
| workspace `name`, `workspace/renamed` | The other agent is doing these now. |
| Children ordered newest first | The web lists children newest first (`sidebar.ts:74,92`); the Swift app lists them oldest first. This is not a field, so it is left alone. |

## OxKit model changes

### `Wire.swift`

1. **`Session`**: add these fields, decoded in `SessionFields`
   (`:1207-1238`):
   - `sidebarRecency: Int64?`: optional, since a child may lack it.
   - `processStarts: [Date]`: `[]` when absent. An empty list means none.
   - `pending: ModelEffort?`
2. **`ShellProcess`** (`:602-632`): make it `public`, `Sendable`,
   `Equatable` and `Identifiable` (`id` = `processID`).
   - Add `description: String?` and `startedAt: Date`.
   - Change `.ended(ShellTermination)` to
     `.ended(ShellTermination, finishedAt: Date)`, so a finish time exists
     only on an ended row.
   - Keep `output` for tool results. It is `""` in the inventory.
3. **`Update`** (`:437-463`):
   - Add `case processes([ShellProcess])`, decoded from `"processes"` in
     `Update.init(from:)` (`:1311-1360`).
   - Change `case prompt(Input)` to carry the recency:
     `case prompt(Input, sidebarRecency: Int64?)`. Decode `sidebar_recency`
     beside `Input`. History never carries it (`protocol.md:681`).
4. **`Snapshot`** (`:1003-1037`):
   - Add `processes: [ShellProcess]` (required).
   - Remove `pending`. The listing becomes its one source (see below).
5. **Request**: add `sessionStopProcess(String, process: String)` →
   `session/stop_process`, reply `done`, beside `sessionInterrupt`
   (`:25,115-116`).

### `Transcript.swift`

- `finish` decodes tool results with a bare `JSONDecoder()` (`:103`). Set
  `dateDecodingStrategy = .iso8601` there. Without it, the new
  `startedAt: Date` fails to decode, and shell rows fall back to raw JSON.
  Update `ShellProcess.detail` (`:147-158`) for the new `.ended` shape.
- Add `public private(set) var processes: [ShellProcess] = []`. Set it from
  `snapshot.processes`, and replace it on `.processes` in `apply`, returning
  `rows.count` (no row changes).
- Remove `pending` (`:257-259,278`).

### `LiveTranscript.swift`

- Publish `processes` (the same change-only assignment as `usage`).
- Drop `pending`, and make `configure(_ settings:)` take settings only.

### New `OxKit/Processes.swift`

Pure ports of `processes.ts` and `clock.ts`:

- `finished(_:)`
- `processGroups(_:) -> (running, finished)`: running rows in oxd's order,
  finished rows latest `finishedAt` first.
- `ProcessStatus { running, stopping, exited, failed, stopped }` and
  `processStatus(_:)`, the rules at `processes.ts:46-60`.
- `processBadge(_ starts: [Date], now: Date) -> (count: Int, next: Date?)`:
  counts starts older than 5 s, and `next` is when the next one crosses
  5 s (`processes.ts:9-21`).
- `formatElapsed(_ seconds: TimeInterval) -> String`: `"7s"`, `"3m 7s"`,
  `"1h 3m 7s"` (`clock.ts:12-19`).

### `Store.swift`

1. **Listing updates**, in `applyToListing` (`:1855-1861`):
   - `.prompt(_, sidebarRecency: r?)`: set `sidebarRecency`.
   - `.processes(rows)`: set `processStarts` to the start times of rows that
     are not finished.
2. **`.sessionConfigured`** (`:1989-1991`): set
   `listing!.sessions[id]?.pending = pending` for any session. Call
   `live.configure(settings)` for the open one.
3. **Pending has one source.**
   - `settings(id)` (`:917-927`) and `settingMenus(id)` (`:951-958`) read
     `session(id)?.pending` in place of `live.pending`.
   - The applied settings still come from the live transcript.
4. **Archive rule.** `familyFree` (`:1657-1660`) also requires
   `pending == nil` on every member, matching `sidebar.ts:196-197` and the
   server's refusal. Update the `canArchive` comment.
5. **Processes.**
   - `public func processes(_ id: String) -> [ShellProcess]?`: nil unless
     `.live(id, _)`.
   - `public func stopProcess(_ id: String, process: String)`: sends
     `.sessionStopProcess` under a new `Pending.stopProcess(String)`
     (session ID), independent of `chat`, so it never blocks Send or Stop.
     Its settle sets `failure = "Can’t Stop Process: \(message)"` on a
     refusal, and ignores `.lost`.
   - `public func canStopProcess(_ id: String, _ p: ShellProcess) -> Bool`:
     the connection is up, the session is live, and the row is neither
     finished nor `stopping`. There is no in-flight state: `oxd` answers by
     publishing `stopping`, and repeats are harmless.

### `Sidebar.swift`

1. **Order.** In `sessionGroups` (`:103-109`), sort the non-archived
   top-level nodes:
   - pinned first;
   - then `sidebarRecency` descending, with nil treated as 0, as the web
     does;
   - ties keep the current newest-created-first order. Use a stable sort
     over the reversed list.

   Archived keeps its current order (`sidebar.ts:72-76`). Active derives
   from the same groups, so it inherits the order. Update the doc comment.
2. **Surfacing.** Replace `SessionNode.waiting` (`:34-38`) with
   `needsAttention`, the web's `showsThrough` (`sidebar.ts:84-87`):
   `session.unread != nil || (!session.archived && (state == .requiresAction
   || state == .running)) || children.contains(where: \.needsAttention)`.
   - Use it in `sidebarEntries` (`:207`) and update that doc comment
     (`:197-200`).
   - `Session.waitsOnUser` stays, since `notify` and others use it.

## UI changes

Wording comes from `Processes.tsx` and `Sidebar.tsx`. Symbols are SF Symbol
analogs of the Lucide icons.

### Both platforms: new `Ox/ProcessesView.swift`

**`ProcessesView(store:)`** for the selected session:

- **Before the session loads** (`processes(id) == nil`): nothing, as the
  web returns null.
- **Empty**: `ContentUnavailableView("No Processes", systemImage:
  "apple.terminal")`.
- **Otherwise**: a `List` labeled "Shell processes".
  - The running rows come first, in an unheaded section.
  - Then `Section("Finished")` with the finished rows.
  - The list holds a `@State Set<String>` of expanded process IDs, so a row
    stays expanded when it moves under Finished (`Processes.tsx:76-84`).
- **Clock**: a `TimelineView(.periodic(from: .now, by: 1))` while any row
  runs; otherwise static (`Processes.tsx:86`).

**`ProcessRow`**:

- **Status icon** with an accessibility label:

  | Status | Label | Icon |
  | --- | --- | --- |
  | `running` | "Running" | small `ProgressView`, secondary |
  | `stopping` | "Stopping" | `ProgressView`, orange |
  | `exited` | "Exited" | `checkmark`, green |
  | `failed` | "Failed" | `xmark`, red |
  | `stopped` | "Stopped" | `stop.fill`, secondary |

  Colors follow `Processes.module.css:133-150`.
- **Title**: the trimmed description, or the command in monospace when there
  is no description. Finished titles are secondary.
- **Expanding**: tapping or clicking the title toggles it. A row with a
  description then shows the full command beneath in monospace. A row
  without one shows its command unwrapped. Accessibility value:
  "Expanded" or "Collapsed", as `GroupHeading` does.
- **Elapsed time**: trailing, monospaced digits. It counts to `finishedAt`
  or to now. Help text: `"Started \(startedAt.formatted())"`.
- **Context menu** (right-click on Mac, long press on iPhone):
  - One item: "Stop", or "Stopping…" while `stopping`.
  - Enabled by `store.canStopProcess`.
  - Calls `store.stopProcess`.

**`ProcessesButtonLabel`**, shared:

- `Label("Processes", systemImage: "apple.terminal")` with `.badge(count)`
  when `count > 0`.
- Accessibility label: `"Processes · \(count) running"` when `count > 0`,
  else "Processes".
- `count` comes from `processBadge(session.processStarts, now:)` inside
  `TimelineView(.explicit(next.map { [$0] } ?? []))`, so the badge appears
  5 s after a start with no polling.

### Mac: `TranscriptView.swift` `DetailView`

The inspector becomes one of two panels, as the web's is
(`DesktopLayout.tsx:110-150`):

- Add `enum InspectorPanel { case files, processes }`, held as
  `@State private var panel: InspectorPanel?`.
- `.inspector(isPresented:)` binds to `panel != nil`. Its content switches on
  `panel`: `FileTreeView` or `ProcessesView`.
- `.onChange(of: panel)` calls `store.setFileTreeShown(panel == .files)`.
  Initialize `panel` from `store.showingFileTree` on appear, so the Files
  state survives as it does today.
- In the primary-action toolbar, add a toggle before Files:
  - It shows `ProcessesButtonLabel`.
  - `.help("Processes")`, `.accessibilityIdentifier("processes")`,
    disabled without a session.
  - On is `panel == .processes`, off is `nil`.
  - The Files toggle sets `.files` or `nil`.

### iPhone: `TranscriptView.swift`, `FilesView.swift`

- Rename `FileRoute` (`FilesView.swift:219-222`) to `DetailRoute`, and add
  `case processes`.
- In the session toolbar, add a `NavigationLink(value: .processes)` with
  `ProcessesButtonLabel`, before Files.
- In the destination, `.processes` → `ProcessesView(store:)`, titled
  "Processes".

### Both platforms: `SidebarView.swift` `SessionRow`

- **Process mark** (`Sidebar.tsx:172,189-191`). When the process badge count
  is > 0, show `Image(systemName: "apple.terminal")` in green before the
  trailing mark.
  - Count it with the same `TimelineView(.explicit…)`.
  - Append ", Has active shell commands" to `status` (`:580-593`).
  - `SessionRow`'s `==` already compares `session`, which now holds
    `processStarts`.
- **Order and surfacing**: no view change. Both come from `Sidebar.swift`.
- **Archive**: no view change. `ActionButton("Archive", can:
  store.canArchive)` picks up the pending rule.

## Steps

1. Wait for the other agent's `apple/` edits to land, or rebase onto them.
   They touch `Wire.swift` (events), `Store.swift` (`applyEvent`, archive
   reply) and `SidebarView.swift`.
2. `Wire.swift`: `ShellProcess`, `Session` fields, the `Update` cases,
   `Snapshot`, the request. Fix the `Transcript.finish` decoder and
   `detail`. Build Mac.
3. `Transcript`, `LiveTranscript`, and `Store`'s pending single source and
   `sessionConfigured`. Build Mac.
4. `Store` listing updates (recency, `processStarts`), `processes`,
   `stopProcess`, `canStopProcess`, `familyFree`. Add `OxKit/Processes.swift`.
5. `Sidebar.swift`: recency order and `needsAttention`.
6. `ProcessesView.swift` and the button label. Mac inspector panel.
   `SessionRow` mark. Build Mac.
7. iPhone route and toolbar. Build iOS.
8. Mac accessibility check (below).
9. Update the punch list in `swiftui-revival.md`: tick the `processes` item
   under §1, Processes under §2, and the Sidebar sub-items "ordering",
   "surfacing" and "process status and pending settings". Record what was
   checked and what wasn't.

## Risks and open questions

1. **Pending "shown without opening the session".** In the web client, the
   listed `pending` drives only the archive rule. No sidebar row shows it.
   This plan matches that: one source for pending, and Archive disabled
   while it is set.
   **Decision:** add a sidebar "settings pending" indicator the web lacks?
   **Recommend no.** Keep parity.
2. **Badge on toolbar items.** Apple documents `.badge` for toolbar items. If
   the Mac toolbar toggle doesn't render it, the accessibility label still
   carries the count. Don't build a custom overlay without asking. Ask the
   user to look.
3. **Concurrent edits** in the same files (step 1).
4. **Dropping `Snapshot.pending`.** This relies on the listing receiving
   `session/configured` for every session, which `oxd` broadcasts to every
   connection (`session.go:614`). The reconnect listing carries `pending`
   (`methods.go:503`). No gap.
5. **Child surfacing now includes running and unread children**, not only
   waiting ones. Closed families will show more rows than before. This is
   intended, matching the web.
6. **OxKit tests still don't compile** (`swiftui-revival.md`). Don't fix that
   here.

## Verification

### Builds

- Mac: `cd apple && timeout 1500 ./build.sh`
- iOS: `timeout 1800 xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator -derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build`

### Mac accessibility check

Use `.agents/scratch/oxrpc.py` for RPC and `state.sh` as the model for
reading the listing. Use `ax.swift` (`dump`, `press`, `menu`) for SwiftUI
labels, which only `AXAttributedDescription` holds, and `pause-ax.js`
(`find`, `press`, `context`, `item`) for menus. Don't view images.

**Setup**

1. `D=$(mktemp -d)`, then `workspace/create {"path": D}`. Note the
   `workspace_id`.
2. Create session A with `session/create`:
   - harness `claude`, the cheapest Claude model from `harness/list`, the
     lowest effort, `permission_mode: "manual"`;
   - prompt: "Use the Ox shell tool to run `sleep 600` with background true
     and description `Disposable sleep`, then reply done."
3. Approve A's shell call: poll `session/get` until `approvals` holds it,
   then `session/approve {response: {behavior: "allow"}}`. Wait until
   `session/get` lists a `background` process.
4. Create session B in the same workspace with the prompt "Reply OK."

**Checks** (open `apple/build/Ox.app`, select A by identifier `session-<A>`)

1. **Recency order.** B's row precedes A's. `session/send` A "Reply OK."
   A's row now precedes B's. Check by `ax.swift dump session-` order.
2. **Sidebar process mark.** A's row value contains "Has active shell
   commands". B's doesn't.
3. **Toolbar control.** The control named "Processes · 1 running" exists.
   Press it. "Shell processes" lists "Disposable sleep" with status
   "Running" and an elapsed time that changes between two dumps.
4. **Stop.** Open the row's context menu: "Stop" is enabled. Press it.
   - `session/get` shows the row `signaled` or `exited`, with
     `stopped: true`.
   - The app shows "Stopped" under "Finished".
   - The control reads "Processes".
   - A's row value no longer mentions shell commands.
   - The context menu now shows "Stop" disabled.
5. **Unverified**, to report as such:
   - child surfacing (it needs a child session);
   - the pending archive rule (pending is too brief to catch);
   - the iPhone UI beyond its build;
   - the badge's appearance.

**Cleanup.** Always run it, even after a failed check:

- `session/destroy` A and B.
- `workspace/remove` the workspace.
- `rm -rf "$D"`.
- Quit the app if the check launched it.
- Confirm `workspace/list` no longer holds the workspace.
