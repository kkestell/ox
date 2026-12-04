# Slop hunt: apple/Sources/OxKit

Area: every `.swift` file in `apple/Sources/OxKit` (21 files, 4656 lines), read in
full, plus the Go files the OxKit types mirror. No code changed. Session creation
(#289/#260) and issues #364/#365 are skipped.

12 findings. Estimated removable: ~95 lines.

---

## SLOP-OK-1 · dead code · `apple/Sources/OxKit/Transcript.swift:140`, `Wire.swift:385-400,695,699,713,958-968`

**Claim:** `Transcript.apply` takes the update's publication time and never reads it,
so the whole `Timed` wrapper (`Snapshot.history`, `UpdateParams.update`,
`Inbound.update(_, _, time:)`, `Store.apply`'s `time`) exists only to carry a `Date`
that is decoded and dropped.

**Proof:**

```
$ rg -n '\btime\b' apple/Sources/OxKit/Transcript.swift
134:        for entry in snapshot.history { apply(entry.update, at: entry.time) }
139:    // apply takes an update and the time oxd published it.
140:    public mutating func apply(_ update: Update, at time: Date) {
```

`time` occurs nowhere else in the file: the body of `apply` (lines 141-190) switch on
`update` alone, and no `Row` carries a time. The only readers of the decoded date:

```
$ rg -n 'Timed' apple/Sources
apple/Sources/OxKit/Wire.swift:382:// Timed is an update with its publication time, which oxd sends on every
apple/Sources/OxKit/Wire.swift:385:public struct Timed: Sendable, Equatable, Decodable {
apple/Sources/OxKit/Wire.swift:695:    public let history: [Timed]
apple/Sources/OxKit/Wire.swift:699:        settings: Settings = Settings(), queued: [Input], history: [Timed], approvals: [Approval] = []
apple/Sources/OxKit/Wire.swift:713:        history = try c.decode([Timed].self, forKey: .history)
apple/Sources/OxKit/Wire.swift:961:    let update: Timed
apple/Sources/OxKit/Wire.swift:967:        update = try Timed(from: decoder)
```

`Update` already decodes itself from the enclosing object (`Timed.init(from:)` passes
the same decoder straight to `Update(from:)`), so dropping `Timed` costs no decoding:
`history: [Update]`, `Inbound.update(String, Update)`, `apply(_ update: Update)`.
Nothing in the app or the tests asserts on a time.

**Removable:** ~20 lines (Wire.swift 382-400, 695, 699-700, 713, 958-968, 793-794;
Transcript.swift 134, 139-140; Store.swift 1059, 1067).

---

## SLOP-OK-2 · duplication (oxd and Ox.app) · `apple/Sources/OxKit/Attachment.swift:13-17,22-37,97-105`; `Chat.swift:115-132`; `Connection.swift:252-272`

**Claim:** Ox.app restates three rules oxd already owns: which image bytes Ox takes and
how many, the base58 form of an ID the client chooses, and where oxd's socket lives.

**Proof — images and their size.**

```
$ rg -n 'maxImageBytes|10 MiB' apple/Sources internal/server internal/agent
apple/Sources/OxKit/Attachment.swift:22:// maxImageBytes is the most image data one prompt carries, as oxd allows.
apple/Sources/OxKit/Attachment.swift:23:let maxImageBytes = 10 << 20
apple/Sources/OxKit/Attachment.swift:35:        return .failure(AttachError("images are larger than 10 MiB"))
internal/server/methods.go:476:// maxImageBytes is the most image data, decoded, one prompt takes.
internal/server/methods.go:477:const maxImageBytes = 10 << 20
internal/server/methods.go:494:			return nil, errors.New("images are larger than 10 MiB")
```

The accepted types are written as five byte signatures in Swift and as a mime list in Go:

```swift
// Attachment.swift:99-105
private let imageSignatures = [
    Signature([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    Signature([0xFF, 0xD8, 0xFF]),
    Signature("GIF87a"),
    Signature("GIF89a"),
    Signature("RIFF....WEBPVP", any: [4, 5, 6, 7]),
]
```

```go
// internal/agent/agent.go:326-341
var imageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}
...
func NewImage(data []byte) (Image, bool) {
	mimeType := http.DetectContentType(data)
	if !IsImageType(mimeType) {
```

The refusal copy has already drifted: Ox.app says
`AttachError("attach PNG, JPEG, GIF, or WebP images")` (Attachment.swift:50), oxd says
`errors.New("images must be PNG, JPEG, GIF, or WebP")` (methods.go:491).

**Proof — IDs.**

```swift
// Chat.swift:115-132
private let base58 = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")
func encodeID(_ number: UInt64) -> String {
    ...
    return String(repeating: "1", count: number.leadingZeroBitCount / 8) + String(digits.reversed())
}
```

```go
// internal/server/id.go:11,26-34
const idAlphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
func encodeID(n uint64) string {
	out := []byte(strings.Repeat("1", bits.LeadingZeros64(n)/8))
```

**Proof — the socket.**

```swift
// Connection.swift:254-270
public func defaultSocketPath(environment: [String: String]) -> String {
    if let runtime = environment["XDG_RUNTIME_DIR"], !runtime.isEmpty {
        return URL(filePath: runtime).appending(path: "ox/oxd.sock").path(percentEncoded: false)
    }
    return stateDirectory(environment: environment).appending(path: "oxd.sock").path(percentEncoded: false)
}
```

```go
// internal/paths/paths.go:44-51
func Socket() (string, error) {
	if dir := os.Getenv("XDG_RUNTIME_DIR"); dir != "" {
		return filepath.Join(dir, "ox", "oxd.sock"), nil
	}
	return file("XDG_STATE_HOME", filepath.Join(".local", "state"), "oxd.sock")
}
```

**Removable:** 0. The app must refuse an oversize or non-image drop before sending and
must choose a canonical ID, and it dials a socket it did not create. Recorded as the
rule written twice, with one copy (the refusal copy) already disagreeing.

---

## SLOP-OK-3 · duplication · `apple/Sources/OxKit/Store.swift:399-403`

**Claim:** `shownWorkspaces` re-implements the "not hidden, by name" rule that
`sessionGroups(_:hidden:)` already applies, so the sidebar's workspace list and the
new-session draft's can disagree.

**Proof:**

```swift
// Store.swift:400-403
public var shownWorkspaces: [Workspace] {
    let hidden = hidden
    return byName(listing?.workspaces.filter { !hidden.contains($0.id) } ?? [])
}
```

```swift
// Sidebar.swift:67-68
public func sessionGroups(_ listing: Listing, hidden: Set<String>) -> SessionGroups {
    let all = byName(listing.workspaces.filter { !hidden.contains($0.id) }).map { workspace in
```

`sessionGroups` keeps every shown workspace (an empty one included, at
`WorkspaceSessions(workspace:sessions:)`), so `shownWorkspaces` can read
`sessionGroups.workspaces.map(\.workspace)`:

```
$ rg -n 'shownWorkspaces' apple/
apple/Sources/Ox/TranscriptView.swift:226:                    ForEach(store.shownWorkspaces) { workspace in
apple/Sources/Ox/TranscriptView.swift:232:                row(store.shownWorkspaces.first { $0.id == form.workspaceID }
apple/Sources/OxKit/Store.swift:400:    public var shownWorkspaces: [Workspace] {
apple/Sources/OxKit/Store.swift:808:        catalog != nil && !shownWorkspaces.isEmpty
apple/Sources/OxKit/Store.swift:817:        let shown = shownWorkspaces
```

**Removable:** ~4 lines.

---

## SLOP-OK-4 · duplication · `apple/Sources/OxKit/Store.swift:953,959,965,971,978`

**Claim:** the rule "a sidebar action needs the link up and nothing on its target in
flight" is written five times, once per action, instead of once by its owner.

**Proof:**

```
$ rg -n 'guard connection != nil' apple/Sources/OxKit/Store.swift
544:        guard connection != nil, case .live(id, _) = transcript, let session = session(id), !session.archived else {
953:        guard connection != nil, !busy(id), let session = session(id) else { return false }
959:        guard connection != nil, !busy(id), let session = session(id), session.archived else { return false }
965:        guard connection != nil, !busy(id), let session = session(id) else { return false }
971:        guard connection != nil, !busy(id), session(id) != nil else { return false }
978:        guard connection != nil, !busy(id), let order = listing?.order[id] else { return false }
```

953 (`familyFree`), 959 (`canUnarchive`), 965 (`canPin`), 971 (`canDestroy`) are
word-for-word the same guard; 978 repeats it for a workspace. `canAddWorkspace`
(982) spells the first half again.

**Removable:** ~8 lines (one guard that yields the session).

---

## SLOP-OK-5 · duplication · `apple/Sources/OxKit/Store.swift:1140-1142` and `1182-1184`

**Claim:** "a key change in flight returns to the state before it" is written twice,
both times spelled as `key != key.reverted`.

**Proof:**

```
$ rg -n 'reverted' apple/Sources
apple/Sources/OxKit/Store.swift:88:    // reverted is the stored state the change in flight started from.
apple/Sources/OxKit/Store.swift:89:    var reverted: OpenRouterKey {
apple/Sources/OxKit/Store.swift:1140:            if case .value(let key) = openRouterKey, key != key.reverted {
apple/Sources/OxKit/Store.swift:1141:                openRouterKey = .value(key.reverted)
apple/Sources/OxKit/Store.swift:1182:        case (.failure(let message), .value(let key)?) where key != key.reverted:
apple/Sources/OxKit/Store.swift:1183:            openRouterKey = .value(key.reverted)
```

`key != key.reverted` is also an indirect way to ask "is a change in flight"; the
enum spells `.saving` and `.removing` for exactly that question (`Store.swift:114`:
`public var openRouterBusy: Bool { openRouterRequest != nil }` asks it a third way).

**Removable:** ~4 lines.

---

## SLOP-OK-6 · duplication · `apple/Sources/OxKit/Store.swift:574` and `954` (complement at `567`)

**Claim:** "a session that is not working" is written three ways: `isWorking` as the
union of two states, `canConfigure` as `||` of three, `familyFree` as an array
containment of the same three.

**Proof:**

```swift
567:        session(id)?.state == .running || session(id)?.state == .requiresAction
574:        return state == .idle || state == .background || state == .parked
954:        return family(session).allSatisfy { [.idle, .background, .parked].contains($0.state) }
```

`Sidebar.swift:29` adds a third notion of the same states for a family
(`session.state != .parked || children.contains(where: \.active)`), and the doc
comments at 944-945 and 950-951 restate the same three states twice more.

**Removable:** ~2 lines.

---

## SLOP-OK-7 · duplication · `apple/Sources/OxKit/Store.swift:1193-1210`

**Claim:** the "if this ID is that pending request, clear it and take the reply" shape
is written four times, and `catalogRequest` and `skillsRequest` are the same block
twice with a different field, type, and log label.

**Proof:**

```swift
1193:        if id == catalogRequest {
1194:            catalogRequest = nil
1195:            switch reply {
1196:            case .catalog(let new): catalog = new
1197:            case .failure(let message): logger.error("harness/list: \(message, privacy: .public)")
1198:            default: break
1199:            }
1200:            return
1201:        }
1202:        if id == skillsRequest {
1203:            skillsRequest = nil
1204:            switch reply {
1205:            case .skills(let new): skills = new
1206:            case .failure(let message): logger.error("skill/list: \(message, privacy: .public)")
1207:            default: break
1208:            }
1209:            return
1210:        }
```

`iphoneRequest` (1211-1219) and `openRouterRequest` (1220-1224) repeat the same
clear-and-return.

**Removable:** ~10 lines.

---

## SLOP-OK-8 · defensive code for an impossible state · `apple/Sources/OxKit/Store.swift:618,627,634,669` (and `555`, `573`)

**Claim:** each caller re-checks what the `can…` guard it just passed already proved:
that the link is up, that the transcript is the live one, and that the session exists.

**Proof:**

```swift
543:    private func free(_ id: String) -> Bool {
544:        guard connection != nil, case .live(id, _) = transcript, let session = session(id), !session.archived else {
545:            return false
546:        }
```

```
$ rg -n 'guard can[A-Za-z]+\(id[^)]*\), let connection' apple/Sources/OxKit/Store.swift
618:        guard canSend(id), let connection else { return }
627:        guard canConfigure(id), let connection else { return }
634:        guard canStop(id), let connection else { return }
669:        guard canAnswer(id, approval), let connection else { return }
```

`canSend`, `canStop` → `free` (544: `connection != nil`). `canConfigure` → `free`.
`canAnswer` (662-664: `connection != nil && …`). So `let connection` on those four
lines can never be nil. Likewise, after `canSend`:

```swift
555:        guard free(id), front(id) == nil, case .live(_, let live) = transcript else { return false }
573:        guard free(id), let state = session(id)?.state else { return false }
```

`free` already required `case .live(id, _) = transcript` and `let session = session(id)`,
so 555's `.live` can never fail to match and 573's `session(id)` can never be nil; both
re-derive a fact `free` had and threw away. The fix is `free` returning the live
transcript and session, not the checks.

**Removable:** ~5 lines.

---

## SLOP-OK-9 · duplication / defensive code · `apple/Sources/OxKit/MacEndpoint.swift:19-35`

**Claim:** `init?(code:)` copies `init?(_:)`'s last-colon split, and its `isASCII`
predicate is implied by the `isNumber` predicate beside it.

**Proof:**

```
$ rg -n 'isASCII|lastIndex\(of: ":"\)' apple/Sources/OxKit/MacEndpoint.swift
22:        guard let split = address.lastIndex(of: ":") else { return nil }
29:        guard let split = code.lastIndex(of: ":") else { return nil }
32:        guard IPv4Address(host) != nil || IPv6Address(host) != nil, port.allSatisfy(\.isASCII), port.allSatisfy(\.isNumber)
```

```swift
21:    public init?(_ address: String) {          // ... 22-23 split, then self.init(host:port:)
28:    public init?(code: String) {
29:        guard let split = code.lastIndex(of: ":") else { return nil }
30:        let host = String(code[..<split])
31:        let port = String(code[code.index(after: split)...])
```

Lines 29-31 are 22-23 again. Line 32's `isASCII` adds nothing: every ASCII character
`isNumber` accepts is ASCII, and `init?(host:port:)` (line 14: `let number = UInt16(port)`)
already refuses anything `UInt16` cannot read.

**Removable:** ~5 lines.

---

## SLOP-OK-10 · duplication / over-engineering · `apple/Sources/OxKit/Transcript.swift:8-12,67-75`

**Claim:** `Tool.Status` is `Tool.Outcome`'s four cases plus `.waiting`, so every
consumer switches over the same four cases twice.

**Proof:**

```swift
 4:    public enum Outcome: Sendable, Equatable {
 5:        case running, done, failed, stopped
 6:    }
10:    public enum Status: Sendable, Equatable {
11:        case running, waiting, done, failed, stopped
12:    }
68:    public func status(awaiting: Set<String>) -> Status {
69:        switch outcome {
70:        case .running: awaiting.contains(id) ? .waiting : .running
71:        case .done: .done
72:        case .failed: .failed
73:        case .stopped: .stopped
74:        }
75:    }
```

`Tool.sentMessage` (63) and `Tool.status` both encode "the call is still running and
something is pending on it"; the view then switches on `Status`
(`apple/Sources/Ox/TranscriptView.swift:653-658`) with the same four outcomes it
already gets from `outcome`. `Outcome` plus the `awaiting` set answers every question.

**Removable:** ~12 lines.

---

## SLOP-OK-11 · inconsistent names · `apple/Sources/OxKit/Store.swift:57-61,65-68`

**Claim:** the same outcome — a fetched thing or why oxd refused it — is `.value` in
`Loaded` and `.loaded` in `ImageLoad`, so a reader learns the concept twice.

**Proof:**

```swift
57:    public enum ImageLoad: Sendable, Equatable {
58:        case loading(RequestID?)
59:        case loaded(Data)
60:        case failed(String)
61:    }
65:    public enum Loaded<Value: Sendable & Equatable>: Sendable, Equatable {
66:        case value(Value)
67:        case failed(String)
68:    }
```

`Loaded` is used four times (`Store.swift:181,185,216,222`) and `ImageLoad` once
(`Store.swift:52`), so the rarer spelling is the one that differs. `TranscriptLoad`
(`17-21`) adds a third vocabulary for the same three outcomes: `.live`, `.loading`,
`.failed`.

**Removable:** ~0 (a rename, not a deletion).

---

## SLOP-OK-12 · duplication / inconsistent names · `apple/Sources/OxKit/ImageProviders.swift:9`

**Claim:** `loadImageProviders` writes out the closure type that `AttachmentCompletion`
already names, so the attachment callback has two spellings.

**Proof:**

```
$ rg -n 'Result<\[Data\], AttachError>\) -> Void' apple/
apple/Sources/OxKit/ImageProviders.swift:9:    _ providers: [NSItemProvider], completion: @escaping @MainActor (Result<[Data], AttachError>) -> Void
apple/Sources/OxKit/Attachment.swift:40:public typealias AttachmentCompletion = @MainActor (Result<[Data], AttachError>) -> Void
```

`apple/Sources/Ox/ImageInput.swift:96` then names the same closure
`to finish: @escaping AttachmentCompletion` for the call.

**Removable:** ~1 line.
