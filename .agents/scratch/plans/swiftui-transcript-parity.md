# Swift apps: transcript parity

Covers the punch-list item "Transcript: an elapsed-time row while the turn
works, sender and child names, and tool calls with linked file paths"
(`../swiftui-revival.md`). It adds three things:

1. a working row driven by `oxd`'s `turn_started_at`;
2. sender and child names on messages, reports and `create_session` rows;
3. tool-call paths shown relative to the session and linked to the existing
   file viewer.

No tests, docs or Makefile work. Swift line numbers are approximate, because
another agent is editing `Wire.swift`, `Store.swift` and `SidebarView.swift`.
Find the code by symbol name.

## What the app does today

| Area | Today | Gap |
| --- | --- | --- |
| Working row | None. `Session.state` follows `.state`/`.parked` (`Store.applyToListing`, ~`Store.swift:1936`). `turn_started_at` isn't decoded. | Everything |
| Received messages and reports | `Row.Kind.received(from: String, text:)` holds `from_label` only (`Transcript.swift:223,410-413`). `Input`/`Input.Report` decode `from_label` only (`Wire.swift:665-712`). The header is `From: <label>` (`TranscriptView.swift` `RowView`, `QueuedView`, `QueuedMessageView`). | `from`, `from_name`, and the name rule |
| Sent messages | `Tool.detail` makes a message only for `send_message`. `SentMessageView` heads it `To: <listing label ?? session ID>`. | The child name first. `create_session` as a message to the new child |
| Child info | `SessionFields.Child` decodes `parent_id` only (`Wire.swift` ~1275). `Session.parentID`. | `name`, `title` |
| Tool summaries | `toolSummary` returns a `String`, the first line capped at 120 (`Wire.swift` ~1503). `compactInput` caps every field (~1518). The field order is `command, file_path, path, pattern, …`. No `Path`. | Path fields kept whole, shown relative and linked. The web's field order |
| Worktree | `Session` has no `worktree`. | Needed for the checkout list |
| File viewer | `Store.showFile(path)` / `closeFile` (`Store.swift` ~1404). On Mac, `FileView` replaces the transcript with Back. On iPhone, `DetailRoute.file(path)` is pushed in `DetailView`'s `NavigationStack`. The Mac subtitle assumes a relative path (`FilesView.swift` ~259-262). | An absolute path's folder |

## Protocol (verified)

### Session list entry (`workspace/list`, `session/created`)

`sessionInfo`, `internal/server/methods.go:486-505`. Web: `protocol.ts:30-48`.

| Field | Server | Web | Notes |
| --- | --- | --- | --- |
| `turn_started_at` | `methods.go:498`, `omitzero` | `protocol.ts:43` | Present only while `running` or `requires_action`. `protocol.md:309-311`; `session.go:393-400` zeroes it outside them. |
| `child` `{parent_id, name, title}` | `methods.go:493` → `store.Child`, `internal/store/store.go:63-69` | `protocol.ts:26-27,37` | The child's label is its `title` (`title.go:48-51`). `protocol.md:80-87` |
| `worktree` | `methods.go:492`, omitted when none | `protocol.ts:36` | A string path. Only presence matters here. |

### Live `turn_started_at`

The `session/update` notification adds `turn_started_at` beside the update
(`session.go:448-453`):

- `type: "state"`: set while working, absent otherwise (`session.go:458-460`;
  `protocol.ts:101`; `protocol.md:1034`).
- `type: "prompt"`: set when the session is working as it takes the prompt
  (`session.go:468-471`; `protocol.ts:97`; `protocol.md:1028`).
- `type: "parked"`: never set (`session.go:461-462`).
- `session/get` history leaves it out (`protocol.md:681`). The listing is its
  one source.

The web's rule:

- `store.ts:677-693`: a prompt carrying it replaces it. A state update sets
  it, or removes it when absent. Parked removes it.
- `transcript.ts:43-48`: the row shows when `state == running` and no tool
  call is unfinished.
- `Transcript.tsx:161-169,261`: `role=progressbar`, `aria-label="Working"`,
  the value and text are `formatElapsed(now - since)`, ticking every second,
  placed after the queued input.

### Sender fields

- `agent.Update` `From`, `FromLabel`, `FromName` (`internal/agent/agent.go:321-323`).
- `agent.Input` (`agent.go:394-396`), and `agent.Report` `{from, from_label,
  from_name?, text}` (`agent.go:425-430`).
- `from_name` is the child's name and absent for a top-level sender
  (`report.go:228-234`). It's set at `report.go:119,249,293`.
- Web: `Sender = {from, from_label, from_name?}` and `Report = Sender & {text}`
  (`protocol.ts:86-94`). Docs: `protocol.md:1049-1054`.
- A message carries all three on the input. Reports carry them per report.
  Both appear in `prompt`, `prompt_queued`, and the snapshot's `queued`.

### Tool input paths

- `tool_use.input` is raw JSON (`agent.go:331`).
- Path fields are `file_path` (Claude), `path` (Pi, Grep/Glob/LS) and `Path`
  (agy `read_file`; `internal/agy/harness_test.go:45`). Web: `toolInput.ts:99`.
- `session/read_file` takes a local relative path or a clean absolute path
  (`files.go:171-186`). It finds the deepest checkout that holds the path: the
  session directory, the workspace path, or a non-archived worktree peer's
  directory (`files.go:211-238`). Otherwise it refuses with "path is outside
  the workspace's checkouts" (`files.go:242-259`).

### Web rules this plan ports

**Names** (`Transcript.tsx:28-35,64-88`; `MessageRow.tsx` heading):

- Received: `From: ` + `from_name ?? listing(from).child.name ?? from_label`.
- Sent with `send_message`: `To: ` + `listing(to).child.name ?? listing(to).label ?? to`.
- Sent with `create_session`: `To: ` + `input.name`.
- `messageInput` (`toolInput.ts:135-142`) requires a nonblank `to`/`text`, or
  a nonblank `name`/`message`.

**Summary field** (`toolInput.ts:79-91,172-179`): `command, file_path,
pattern, path, Path, url, query, prompt, description, skill, name`, after the
tool's specific field, then the remaining keys sorted.

**Path display** (`toolInput.ts:119-124,151`; `files.ts:4-10`):

- A path field keeps its first line uncapped.
- It's shown relative to the session's `directory`: strip `directory/`, or
  show `.` for the directory itself. Paths outside it stay absolute.
- Then it's capped at 120 characters.
- The folder truncates before the file name (`ToolRow.tsx:50-57`,
  `Transcript.module.css:89-101`).

**Which paths qualify** (`files.ts:36-58,72-99`):

- Links exist only for a listed, non-archived session.
- `checkouts` = the workspace `path` plus the `directory` of every
  non-archived peer that has a `worktree`.
- Resolve the path against the base, which for tool rows is the session
  `directory`. Normalize `.` and `..`.
- Inside `directory/`: open it as a relative path.
- Otherwise, inside some `checkout/`: open it as an absolute path.
- Otherwise: no link. The directory itself, or a checkout root, is not a link.

The web never links tool-row paths. It applies these rules only to Markdown
links (see Decisions).

## OxKit model changes

### `Wire.swift`

- **`Sender`** (new): `public struct Sender: Sendable, Equatable, Decodable {
  id ("from"), label ("from_label"), name: String? ("from_name") }`.
- **`Input`**: replace `fromLabel: String?` with `sender: Sender?`. Decode it
  only when `from` is present, from the same container. `Input.Report`
  becomes `{ sender: Sender, text }`, decoded from its own container. Update
  `Input.init(messageID:text:…)` to match.
- **`Session`**:
  - Replace `parentID: String?` with `child: Child?`, where `public struct
    Child: Sendable, Equatable { parentID, name, title }`.
  - Update the 5 call sites to `child?.parentID`: `Sidebar.swift:106`,
    `Store.swift` ~1698/1722/1729, `SidebarView.swift:260`. No mirrored
    `parentID` accessor.
  - Add `public let worktree: String?`.
  - Add `public private(set) var turnStartedAt: Date?`.
  - Make `state` `public private(set)`. Add one mutator, `mutating func
    show(_ state: SessionState, turnStartedAt: Date?)`, which stores
    `turnStartedAt` only when `state.isWorking` and nil otherwise, mirroring
    `showLocked`. Add `mutating func tookPrompt(turnStartedAt: Date)`, which
    sets it while working. Nothing else writes either field.
- **`SessionFields`**: decode `child {parent_id, name, title}`, `worktree`,
  and `turn_started_at`. Pass them to `Session`.
- **`Update`**:
  - `.state(SessionState)` becomes `.state(SessionState, turnStartedAt: Date?)`.
  - `.prompt(Input, sidebarRecency:)` gains `turnStartedAt: Date?`.
  - Decode `turn_started_at` in `Update.init(from:)`. It's absent in
    history, so nil there.
  - Every `case .state` pattern adds `, _`: `Store.changesFiles` and
    `Transcript.apply`.
- **`compactInput`**: keep `file_path`, `path` and `Path` as their first line,
  trimmed and uncapped. For a tool named `create_session`, with or without the
  `mcp__<server>__` prefix, keep `name` and `message` whole, as `send_message`
  keeps `to` and `text`.
- **`subjectFields`**: use the web's order, with `Path` added.
- **`toolSummary`** returns `ToolSummary`: `enum ToolSummary: Equatable {
  case text(String), path(String, opens: Bool) }`. `.path` holds the raw path
  when the chosen field is a path field. `opens` is true only for the file
  tools of Decision 2: `toolLabel` is `Read`, `Edit`, `Write` or `View`, plus
  agy's `read_file`, `write_file` and `edit_file`. If the user chooses to
  link every path, `opens` goes away. `Approval.subject` uses the text it held
  before (`.text` or the path capped by `firstLine`), so approvals stay
  unchanged.

### New `OxKit/FileLinks.swift`

- `func relativePath(_ path: String, in directory: String) -> String`, a port
  of `files.ts:4-10`.
- `public struct FileLinks: Sendable, Equatable { directory: String;
  checkouts: [String] }`, with `func target(_ path: String) -> String?`. It
  ports `linkTarget`'s path branch (`files.ts:88-98`), with base =
  `directory`. It returns the relative or absolute path `session/read_file`
  takes, or nil. Tool inputs are plain paths, so it doesn't percent-decode,
  strip `:line`, or handle schemes and fragments.
- `extension Listing { public func fileLinks(_ id: String) -> FileLinks? }`, a
  port of `sessionFileLinks` (`files.ts:36-58`). It returns nil for a missing
  or archived session. The checkouts are the workspace path plus
  non-archived peers with `worktree`, sorted.

### `Transcript.swift`

- `Row.Kind.received(from: String, text:)` becomes `.received(Sender, text:
  String)`. `appendInput` passes `report.sender` / `input.sender`.
- `Tool.Message` becomes `{ recipient: Recipient; text }`, with `enum
  Recipient: Equatable { case session(String), child(name: String) }`.
  - `Tool.detail` makes `.session(to)` for `send_message` with a nonblank
    `to`/`text`.
  - It makes `.child(name:)` for `create_session` with a nonblank
    `name`/`message`. Use `ox.name(of:)`, as now.
  - `sentMessage` keeps its running-or-done rule.
- Add `public private(set) var unfinished: Set<String>` to `Transcript`. It's
  the index the web keeps (`transcript.ts:36,194,156`), with the same
  lifecycle as the rows:
  - `.toolUse` inserts the ID.
  - `.toolResult` removes it.
  - `end()` clears the set.

### `LiveTranscript.swift`

Publish `public private(set) var toolRunning: Bool`, which is
`!model.unfinished.isEmpty`. Set it in `init` and `apply` only when it
changes, like the other fields.

### `Store.swift`

- `applyToListing`:
  - `.state(s, since)` → `listing?.sessions[id]?.show(s, turnStartedAt: since)`.
  - `.parked` → `show(.parked, turnStartedAt: nil)`.
  - `.prompt(_, recency, since)` → set the recency as now, and call
    `tookPrompt(turnStartedAt:)` when `since` is set.
- Add `public func workingSince(_ id: String) -> Date?`: the session's
  `turnStartedAt` when its `state == .running` and the shown live transcript
  for `id` has `!toolRunning`. This decides the rule in one place, the port
  of `workingSince`.

## UI changes

All are in `apple/Sources/Ox/TranscriptView.swift` unless noted. They're
shared by both platforms except for the link control.

### Working row

- `TranscriptView` gains `var workingSince: Date? = nil`.
  - `SessionContent` passes `store.workingSince(shown.id)`.
  - `DraftView` passes nothing.
- After the queued-input group, `if let since`: `TimelineView(.periodic(from:
  since, by: 1))` showing an `HStack` of a small `ProgressView()` and
  `Text(formatElapsed(context.date.timeIntervalSince(since)))`.
  - `formatElapsed` is the existing `OxKit/Processes.swift:58-59`, the same
    format as the web's `clock.ts`.
  - Style it `.foregroundStyle(.secondary)`, with top padding 20, the gap
    between items.
- Accessibility: `.accessibilityElement(children: .ignore)`,
  `.accessibilityLabel("Working")`, `.accessibilityValue(elapsed)`, and
  `.accessibilityIdentifier("row-working")`.

### Names

- **`SenderName`** (new, small view, reads `@Environment(Store.self)`):
  `sender.name ?? store.listing?.sessions[sender.id]?.child?.name ??
  sender.label`.
  - Use it for `RowView` `.received`, `QueuedView`'s reports and message
    (`QueuedMessageView` takes `Sender`), and the image condition, which
    becomes `input.sender != nil || input.reports != nil`.
  - `MessageView` takes `header: String`, so `SenderName` can be a function
    of the store instead of a view. Call it inside the view that already
    reads the store, so a listing change re-renders past `RowView`'s
    `.equatable()`, as `SentMessageView` does today.
- **`SentMessageView`** header:
  - `.session(id)` → `To: ` + `child?.name ?? label ?? id`, from
    `store.listing?.sessions[id]`.
  - `.child(name)` → `To: \(name)`.
- Wording, from `MessageRow.tsx`: `From: <name>`, `To: <name>`.

### Paths in tool rows

- `RowView` gains `links: FileLinks?` and `directory: String?`, both values
  included in `==`. `TranscriptView` gains the same two parameters.
  `SessionContent` passes `store.listing?.fileLinks(shown.id)` and the
  session's `directory`. `DraftView` passes nil.
- `ToolView.summary` becomes `ToolSummary`. Resolve it in `RowView`:
  - `.text(t)` → as today.
  - `.path(raw, opens)` → display = `firstLine(of: relativePath(raw, in:
    directory))`, and file = `opens ? links?.target(raw) : nil`.
- `ToolView.line` renders a path summary as `Text(display)` with
  `.truncationMode(.head)`, so the file name stays.
- When `file != nil`, wrap that text in `FilePathLink(path: file)`:
  - **Mac:** `Button { store.showFile(path) }` with `.buttonStyle(.link)`.
    The existing `FileView` replaces the transcript, with Back.
  - **iPhone:** `NavigationLink(value: DetailRoute.file(path))`. The
    transcript is inside `DetailView`'s `NavigationStack`, whose
    `navigationDestination` already shows `FileView`.
  - With a link, the line uses `.accessibilityElement(children: .contain)`
    instead of `.combine`, so the link stays a button named by its displayed
    path.
- Shell rows never have a path summary. Their `specific` field is
  `description`, or else `command`, so the link never nests in the disclosure
  button.

### `FilesView.swift` `FileView` (Mac)

The `folder` subtitle uses the web's `fileFolder` (`files.ts:128-132`):

- an absolute path → its parent;
- a relative path → `directory` + its parent, as now.

## Steps

1. Wait until the workspace-rename work in `Wire.swift`, `Store.swift` and
   `SidebarView.swift` has landed in this checkout. Then rebase onto it.
2. `Wire.swift`:
   - add `Sender`, and the `Input` and `Report` changes;
   - add `Session.Child`, `worktree`, `turnStartedAt`, `show` and
     `tookPrompt`;
   - update `SessionFields`;
   - add `turnStartedAt` to `Update`;
   - change `compactInput`, `subjectFields` and `ToolSummary`.

   Fix the `parentID` call sites and `Approval.subject`.
3. `FileLinks.swift`.
4. `Transcript.swift`: `received(Sender)`, `Tool.Message.Recipient`, and
   `unfinished`. `LiveTranscript.toolRunning`.
5. `Store.swift`: `applyToListing` and `workingSince`.
6. `TranscriptView.swift`: the working row, names, and path summaries with
   `FilePathLink`. Then `FilesView.swift`'s folder subtitle.
7. Both builds, then the Mac check.

## Out of scope

- **Markdown links and bare paths in replies, prompts, reasoning and
  messages** (`markdown.ts:6,20-75`). `Markdown.swift:171-177` keeps only
  web and mail links. This is the File viewer item "clickable paths scoped to
  the checkout and the transcript". It needs `OpenURLAction` and a bare-path
  pass. `FileLinks` here is what it would reuse.
- **The sent message's tool output in the expanded body**, and showing a
  running `send_message` as a tool row (`Transcript.tsx:77-87`). Not asked.
  The current Swift behavior stays.
- **`stopped_by`.** The web doesn't display it (`swiftui-revival.md`).
- **Child `title` anywhere but the label.** `oxd` already sends it as the
  `label` (`title.go:50-51`), which the sidebar shows. The web shows nothing
  else.
- **File tree selection** for an absolute path opened from the transcript.
  The tree shows the session directory only.
- **URLs and tabs for files.**

## Risks and open questions

1. **Linking tool paths goes beyond the web.** The web shows tool paths
   relative but doesn't link them. The task asks for links, so this plan
   applies the web's Markdown-link rules to them.
   **Decision:** link tool-row paths? **Recommend yes**, as asked.
2. **Folder paths.**
   - `path` on Grep, Glob and LS is usually a folder. `session/read_file`
     fails on it, so the viewer would show "Can’t Open File".
   - Options: link every path field, or only file tools (Read, Edit, Write,
     View after aliasing, which covers Pi's `read`, `edit`, `write` and
     agy's `read_file`, `write_file`, `edit_file`).
   - **Recommend file tools only:** no dead links, and one rule set in
     `ToolSummary`'s construction.
3. **Markdown file links now or later** (out of scope above). **Recommend
   later**, as the File viewer item. It touches the Markdown parser.
4. **Concurrent edits** to `Wire.swift`, `Store.swift` and `SidebarView.swift`
   (step 1). The `parentID` change touches `SidebarView.swift:260`.
5. **Working-row timing.** It shows only while `running` with no unfinished
   call. A turn that starts with a tool call shows it only briefly. This
   matches the web.
6. **`.truncationMode(.head)`** approximates the web's folder-first ellipsis
   with one `Text`. Ask the user to look if it matters.
7. **OxKit tests still don't compile** (`swiftui-revival.md`). Leave them.

## Verification

### Builds

- Mac: `cd apple && timeout 1500 ./build.sh`
- iOS: `timeout 1800 xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator -derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build`

### Mac accessibility check

Tools:

- `.agents/scratch/oxrpc.py` for RPC.
- `state.sh` as the model for reading the listing.
- `ax.swift PID dump|press|menu` for SwiftUI labels, which only
  `AXAttributedDescription` holds.
- Don't view images.

**Setup**

1. `D=$(mktemp -d)`, `mkdir "$D/notes"`, `printf 'hello\n' > "$D/notes/a.txt"`,
   then `workspace/create {"path": D}`.
2. Create session A with `session/create`:
   - the cheapest model from `harness/list`, the lowest effort, and
     `permission_mode: "manual"`;
   - the prompt: "Read notes/a.txt with your file-reading tool. Then use
     create_session to start a child named `kid`, titled `Check: names`, with
     the message `Reply OK.` Then reply done."
3. Approve each approval A raises (`session/get` → `session/approve` allow,
   as in `proc-approve.py`) until `state.sh` shows A idle and the child has
   reported. The child's ID is the session whose `child.parent_id` is A.

**Checks** (open `apple/build/Ox.app`, select `session-<A>`)

1. **Path link.**
   - A button named `notes/a.txt` exists: relative, not `D/notes/a.txt`.
   - Press it. The window shows `a.txt`, with the subtitle `D/notes`, and
     the text `hello`.
   - Press Back.
2. **Names.** Row headers `To: kid` (the `create_session` row) and
   `From: kid` (the child's report) exist. The sidebar child row reads
   `Check: names`.
3. **Working row.**
   - `session/send` A "Write three short paragraphs about rivers." Dump
     `Working` at once: an element named `Working` with a value such as `1s`.
     A second dump shows a larger value.
   - After A goes idle, no `Working` element remains.
   - If the turn ended before the first dump, report this check as
     unverified. Don't loop.
4. **Unverified**, to report as such: the iPhone UI beyond its build, worktree
   checkouts as link targets, and how the rows look.

**Cleanup.** Always run it, even after a failed check:

- `session/destroy` the child, then A.
- `workspace/remove` the workspace.
- `rm -rf "$D"`.
- Quit the app if the check launched it.
- Confirm `workspace/list` no longer holds the workspace.
