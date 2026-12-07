import Foundation
import Observation
import Testing
import UniformTypeIdentifiers
@testable import OxKit

// RecordingNotifier records the notices the store posts and withdraws; it is
// observable so a test can wait on them.
@MainActor
@Observable
private final class RecordingNotifier: Notifier {
    var posted: [Notice] = []
    var withdrawn: [NoticeKey] = []

    func post(_ notice: Notice) { posted.append(notice) }
    func withdraw(_ key: NoticeKey) { withdrawn.append(key) }
}

// Changes records whether anything that read observed while changes
// tracked it has changed since.
private final class Changes: @unchecked Sendable {
    var changed = false
}

@MainActor
private func changes(_ read: () -> Void) -> Changes {
    let result = Changes()
    withObservationTracking(read) { result.changed = true }
    return result
}

// fileReply answers a file tree request: an empty folder, or the changes
// listed in files on branch.
private func fileReply(
    _ request: (id: Int, method: String, params: [String: Any]), branch: String = "main", files: [[String: Any]] = []
) -> String {
    if request.method == "session/list_changes" {
        return reply(request.id, ["branch": branch, "files": files])
    }
    return reply(request.id, ["entries": [Any]()])
}

// toolResult is a tool result of the session's, which may change its files.
private func toolResult(_ session: String) -> String {
    update(session, ["type": "tool_result", "tool_use_id": "t", "result": ["text": "", "is_error": false]])
}

// ControlledImageProvider takes a load request at once, as the drop handler
// makes it, and delivers the data or an error when the test tells it.
private final class ControlledImageProvider: NSItemProvider, @unchecked Sendable {
    private var loaded: (@Sendable (Data?, (any Error)?) -> Void)?
    var started: Bool { loaded != nil }

    override init() {
        super.init()
        registerDataRepresentation(forTypeIdentifier: "public.png", visibility: .all) { _ in nil }
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func loadDataRepresentation(
        forTypeIdentifier typeIdentifier: String,
        completionHandler: @escaping @Sendable (Data?, (any Error)?) -> Void
    ) -> Progress {
        loaded = completionHandler
        return Progress(totalUnitCount: 1)
    }

    func finish(_ bytes: Data) {
        let completion = loaded
        loaded = nil
        completion?(bytes, nil)
    }

    func fail(_ error: any Error) {
        let completion = loaded
        loaded = nil
        completion?(nil, error)
    }
}

// Harness runs a store that dials a Unix socket the test listens on; the
// test drives the other end of each connection as oxd.
@MainActor
private final class Harness {
    var peers: [Peer] = []
    // errorAtDial records, for each dial, the error of the link it replaces.
    var errorAtDial: [String?] = []
    var store: Store!
    let notices = RecordingNotifier()
    private let listener: UnixPeerListener

    init(drafts: DraftFolder? = nil) throws {
        listener = try UnixPeerListener()
        store = Store(dial: { [unowned self] in
            if case .down(let error) = self.store.link { self.errorAtDial.append(error) }
            let connection = try await dial(path: listener.path)
            peers.append(try await listener.accept())
            return connection
        }, retryDelay: .zero, notifier: notices, drafts: drafts)
    }

    var peer: Peer { peers.last! }

    // start starts the store and waits for its connection.
    func start() async throws {
        store.start()
        try await waitUntil { if case .up = self.store.link { true } else { false } }
    }

    // connect starts the store and answers its workspace/list with listing,
    // list.jsonl's by default, and its harness/list with catalog,
    // harness.jsonl's by default.
    func connect(_ listing: [String: Any]? = nil, catalog: [String: Any]? = nil) async throws {
        try await start()
        let request = try await peer.request()
        #expect(request.method == "workspace/list")
        try await peer.write(reply(request.id, listing ?? listingFixture))
        let catalogRequest = try await peer.request()
        #expect(catalogRequest.method == "harness/list")
        try await peer.write(reply(catalogRequest.id, catalog ?? catalogFixture))
        try await waitUntil { self.store.listing != nil && self.store.catalog != nil }
    }

    // open selects a session and answers its session/get with history.
    func open(_ session: String, history: [[String: Any]], approvals: [[String: Any]] = []) async throws {
        store.select(session)
        let request = try await peer.request()
        #expect(request.method == "session/get")
        #expect(request.params["session_id"] as? String == session)
        try await peer.write(reply(request.id, snapshot(history, approvals: approvals)))
        try await waitUntil { self.live != nil }
    }

    // reconnect closes oxd's end and waits for the store's next connection.
    func reconnect() async throws {
        guard case .up(let first) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
        peer.shut()
        try await waitUntil { if case .up(let c) = self.store.link { c !== first } else { false } }
    }

    var live: LiveTranscript? {
        if case .live(_, let transcript) = store.transcript { transcript } else { nil }
    }

    var session: [String: Session] { store.listing?.sessions ?? [:] }
}

// DialCount counts a store's dials; it is observable so a test can wait on
// them.
@MainActor
@Observable
private final class DialCount {
    var count = 0
}

// listingFixture is list.jsonl's workspace/list result.
private var listingFixture: [String: Any] {
    get throws { try #require(try json(fixture("list.jsonl")[0])["result"] as? [String: Any]) }
}

// editedListing is the fixture's listing with the first workspace's sessions
// changed by edit.
private func editedListing(_ edit: ([[String: Any]]) -> [[String: Any]]) throws -> [String: Any] {
    var listing = try listingFixture
    var workspaces = listing["workspaces"] as! [[String: Any]]
    workspaces[0]["sessions"] = edit(workspaces[0]["sessions"] as! [[String: Any]])
    listing["workspaces"] = workspaces
    return listing
}

// catalogFixture is harness.jsonl's harness/list result.
private var catalogFixture: [String: Any] {
    get throws { try #require(try json(fixture("harness.jsonl")[0])["result"] as? [String: Any]) }
}

// catalogOfferingSkills is catalogFixture with only the harnesses named in
// offering offering skills.
private func catalogOfferingSkills(_ offering: Set<String>) throws -> [String: Any] {
    var catalog = try catalogFixture
    var harnesses = catalog["harnesses"] as! [String: [String: Any]]
    for name in harnesses.keys { harnesses[name]!["skills"] = offering.contains(name) }
    catalog["harnesses"] = harnesses
    return catalog
}

// snapshot is a session/get result with the session's settings.
private func snapshot(
    _ history: [[String: Any]] = [], queued: [[String: Any]] = [], approvals: [[String: Any]] = []
) -> [String: Any] {
    [
        "model": "claude-haiku-5-5", "effort": "low", "permission_mode": "manual", "state": "idle", "queued": queued,
        "history": history.map { ["time": "2026-11-30T00:00:00Z"].merging($0) { $1 } }, "approvals": approvals,
    ]
}

private func approvalFields(
    _ id: String, _ tool: String = "Bash", _ input: [String: Any] = ["command": "ls"], toolUseID: String? = nil
) -> [String: Any] {
    var request: [String: Any] = ["tool_name": tool, "input": input, "subtype": "can_use_tool"]
    if let toolUseID { request["tool_use_id"] = toolUseID }
    return ["request_id": id, "request": request]
}

private func asked(_ session: String, _ id: String, _ tool: String = "Bash", _ input: [String: Any] = ["command": "ls"]) -> String {
    update(session, ["type": "approval"].merging(approvalFields(id, tool, input)) { $1 })
}

private func ended(_ session: String, _ id: String, _ type: String = "approval_answered") -> String {
    update(session, ["type": type, "request_id": id])
}

private let workspace = "workspace1"
private let pinned = "pinned"
private let top = "top"

private func prompt(_ text: String) -> [String: Any] { ["type": "prompt", "message_id": "m", "text": text] }
private func delta(_ text: String) -> [String: Any] { ["type": "text_delta", "message_id": "m", "text": text] }

@MainActor
@Suite(.timeLimit(.minutes(1))) struct StoreTests {
    @Test func pairedReconnectReadsFreshStateAndKeepsAnInterruptedSendAsADraft() async throws {
        let listener = try await PairedListener()
        let store = Store(pairing: listener.pairing, retryDelay: .zero)
        store.start()
        defer { store.suspend() }
        try await waitUntil { if case .up = store.link { true } else { false } }
        guard case .up(let original) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
        let peer = try await listener.accept()
        let initialList = try await peer.request()
        let initialCatalog = try await peer.request()
        try await peer.write([reply(initialList.id, listingFixture), reply(initialCatalog.id, catalogFixture)])
        try await waitUntil { store.listing != nil && store.catalog != nil }
        store.select(pinned)
        let initialGet = try await peer.request()
        #expect(initialGet.method == "session/get")
        try await peer.write(reply(initialGet.id, snapshot([prompt("Before.")])))
        try await waitUntil { if case .live = store.transcript { true } else { false } }
        store.setDraft(pinned, "Kept when the connection drops.")
        store.send(pinned)
        #expect(try await peer.request().method == "session/send")
        peer.shut()

        try await waitUntil { if case .up(let current) = store.link { current !== original } else { false } }
        let nextPeer = try await listener.accept()
        let list = try await nextPeer.request()
        let catalog = try await nextPeer.request()
        let get = try await nextPeer.request()
        #expect([list.method, catalog.method, get.method] == ["workspace/list", "harness/list", "session/get"])
        try await nextPeer.write([
            reply(list.id, listingFixture),
            reply(catalog.id, catalogFixture),
            reply(get.id, snapshot([prompt("After.")], approvals: [approvalFields("while-away")])),
        ])
        try await waitUntil { store.waiting(pinned).map(\.id) == ["while-away"] }
        guard case .live(_, let current) = store.transcript else {
            Issue.record("expected an updated transcript")
            return
        }
        #expect(current.rows.first?.kind == .input([.paragraph(AttributedString("After."))]))
        #expect(store.draft(pinned) == "Kept when the connection drops.")
        #expect(store.chat(pinned).error == "lost connection to oxd")
    }

    @Test func suspendingAnInProgressPairedConnectionLetsTheReplacementConnect() async throws {
        let listener = try await PairedListener()
        let store = Store(pairing: listener.pairing, retryDelay: .zero)
        store.start()
        defer { store.suspend() }
        guard case .down(error: nil) = store.link else {
            Issue.record("link is \(store.link) while connecting")
            return
        }
        store.suspend()
        guard case .down(error: nil) = store.link else {
            Issue.record("link is \(store.link) after suspending")
            return
        }
        store.start()
        try await waitUntil { if case .up = store.link { true } else { false } }
    }

    @Test func updatesBeforeTheSnapshotAreInItAndAfterApply() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(pinned)
        let request = try await h.peer.request()
        try await h.peer.write([
            update(pinned, delta("A")),
            reply(request.id, snapshot([prompt("Go."), delta("A")])),
            update(pinned, delta("B")),
        ])
        try await waitUntil { h.live != nil }
        try await h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.live?.rows.map(\.kind) == [
            .input([.paragraph(AttributedString("Go."))]),
            .replyTail("AB"),
        ])
    }

    @Test func updatesReadAcrossManyWritesApplyInOrder() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [prompt("Go.")])
        for i in 0..<40 {
            try await h.peer.write(update(pinned, delta("\(i) ")))
        }
        try await h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.live?.rows.last?.kind == .replyTail((0..<40).map { "\($0) " }.joined()))
    }

    @Test func contextReachesTheStoreAndABareOneClearsIt() async throws {
        let h = try Harness()
        try await h.connect()
        let context = { (tokens: Int) -> [String: Any] in
            ["type": "context", "message_id": "m", "context": ["tokens": tokens, "window": 200000]]
        }
        try await h.open(pinned, history: [prompt("Go."), context(1000)])
        #expect(h.store.context(pinned) == ContextUsage(tokens: 1000, window: 200000))
        try await h.peer.write(update(pinned, context(5000)))
        try await waitUntil { h.store.context(pinned) == ContextUsage(tokens: 5000, window: 200000) }
        try await h.peer.write(update(pinned, ["type": "context", "message_id": "m"]))
        try await waitUntil { h.store.context(pinned) == nil }
    }

    @Test func growingReplyInvalidatesOnlyItsRow() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [prompt("Go."), delta("A")])
        let live = try #require(h.live)
        let first = try #require(live.rows.first)
        let tail = try #require(live.rows.last)
        let detail = changes {
            _ = h.store.transcript.shown
            _ = live.rows
            _ = live.queued
            _ = h.store.chat(pinned)
            _ = h.store.awaiting(pinned)
            _ = h.store.settingMenus(pinned)
            _ = h.store.canSend(pinned)
            _ = h.store.canStop(pinned)
            _ = h.store.usage(pinned)
            _ = h.store.context(pinned)
        }
        let earlier = changes { _ = first.value }
        let growing = changes { _ = tail.value }
        try await h.peer.write(update(pinned, delta("B")))
        try await waitUntil { tail.kind == .replyTail("AB") }
        #expect(h.live === live)
        #expect(live.rows.last === tail)
        #expect(growing.changed)
        #expect(!earlier.changed)
        #expect(!detail.changed)

        let list = changes { _ = live.rows }
        try await h.peer.write(update(pinned, delta("\n\nNext\n")))
        try await waitUntil { live.rows.count == 3 }
        #expect(list.changed)
        #expect(live.rows[1] === tail)
        #expect(tail.kind == .reply([.paragraph(AttributedString("AB"))]))
        #expect(live.rows.last?.kind == .replyTail("Next\n"))
    }

    @Test func aReplyWrittenAfterUpdatesAppliesAfterThem() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(pinned)
        let request = try await h.peer.request()
        try await h.peer.write(update(pinned, delta("A")))
        try await h.peer.write(reply(request.id, snapshot([prompt("Go."), delta("A")])))
        try await h.peer.write(update(pinned, delta("B")))
        try await h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.live?.rows.map(\.kind) == [
            .input([.paragraph(AttributedString("Go."))]),
            .replyTail("AB"),
        ])
    }

    @Test func closedAppliesTheLinesBeforeIt() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [prompt("Go.")])
        guard case .up(let first) = h.store.link else {
            Issue.record("link is \(h.store.link)")
            return
        }
        try await h.peer.write(update(pinned, delta("A")))
        try await h.peer.write(update(pinned, delta("B")))
        h.peer.shut()
        try await waitUntil { if case .up(let c) = h.store.link { c !== first } else { false } }
        #expect(h.errorAtDial == [nil, "oxd closed the connection"])
        #expect(h.store.transcript.shown?.transcript.rows.last?.kind == .replyTail("AB"))
    }

    @Test func stateAfterTheListingReplyApplies() async throws {
        let h = try Harness()
        try await h.start()
        let request = try await h.peer.request()
        try await h.peer.write([
            update(top, ["type": "state", "state": "running"]),
            reply(request.id, listingFixture),
            update(pinned, ["type": "state", "state": "requires_action"]),
        ])
        try await waitUntil { h.store.listing != nil }
        try await h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.session[pinned]?.state == .requiresAction)
        #expect(h.session[top]?.state == .idle)
    }

    @Test func replyForAnEarlierSelectionDoesNotInstall() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(top)
        let first = try await h.peer.request()
        h.store.select(pinned)
        let second = try await h.peer.request()
        try await h.peer.write([
            reply(first.id, snapshot([prompt("First.")])),
            event("session/labeled", ["session_id": pinned, "label": "Marked"]),
        ])
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        guard case .loading(pinned, nil) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        try await h.peer.write(reply(second.id, snapshot([prompt("Second.")])))
        try await waitUntil { h.live != nil }
        #expect(h.live?.rows.map(\.kind) == [
            .input([.paragraph(AttributedString("Second."))])
        ])
    }

    @Test func failedLoadShowsItsError() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(top)
        let request = try await h.peer.request()
        try await h.peer.write(refuse(request.id, "unknown session", code: -32602))
        try await waitUntil { if case .failed = h.store.transcript { true } else { false } }
        guard case .failed(let id, let message) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        #expect(id == top)
        #expect(message == "unknown session")
    }

    @Test func anOxdNotListeningYetShowsNoErrorUntilADialFails() async throws {
        let dials = DialCount()
        var errors: [any Error] = [
            LaunchError.starting, DialError.notListening("/s"), DialError.failed("/s", "Permission denied"),
        ]
        let store = Store(dial: {
            dials.count += 1
            throw errors.removeFirst()
        }, retryDelay: .seconds(3600))
        for attempt in 1...2 {
            store.start()
            try await waitUntil { dials.count == attempt }
            guard case .down(error: nil) = store.link else {
                Issue.record("link is \(store.link)")
                return
            }
        }
        store.start()
        try await waitUntil { if case .down(error: _?) = store.link { true } else { false } }
        guard case .down(error: "could not connect to /s: Permission denied"?) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
    }

    // A failed dial is tried again, until the Mac answers that it does not
    // pair with the iPhone.
    @Test func aMacThatDoesNotPairWithTheIPhoneIsNotDialedAgain() async throws {
        let dials = DialCount()
        let store = Store(dial: {
            dials.count += 1
            if dials.count == 1 { throw ConnectError(description: "connection to oxd timed out") }
            throw Unpaired()
        }, retryDelay: .zero)
        store.start()
        try await waitUntil { if case .down(error: "\(Unpaired())"?) = store.link { true } else { false } }
        #expect(dials.count == 2)
        try await Task.sleep(for: .milliseconds(100))
        #expect(dials.count == 2)
    }

    @Test func reconnectsAndReloads() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [prompt("Before.")])
        let before = h.live!.rows.map(\.value)
        #expect(h.store.chat(pinned).acting.isEmpty)
        guard case .up(let first) = h.store.link else {
            Issue.record("link is \(h.store.link)")
            return
        }
        h.peer.shut()
        try await waitUntil { if case .up(let c) = h.store.link { c !== first } else { false } }
        #expect(h.errorAtDial == [nil, "oxd closed the connection"])
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        let get = try await h.peer.request()
        #expect(list.method == "workspace/list")
        #expect(catalog.method == "harness/list")
        #expect(get.method == "session/get")
        #expect(get.params["session_id"] as? String == pinned)
        guard case .loading(pinned, let previous?) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        #expect(previous.rows.map(\.value) == before)
        try await h.peer.write([
            reply(list.id, listingFixture),
            reply(catalog.id, catalogFixture),
            reply(get.id, snapshot([prompt("Before."), delta("After.")])),
        ])
        try await waitUntil { h.live?.rows.count == 2 }
        #expect(h.store.chat(pinned).acting.isEmpty, "a reload is not the user acting")
    }

    @Test func destroyingTheSelectionClearsItAndArchivingKeepsIt() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [prompt("Hi.")])
        try await h.peer.write(event("session/archived", ["session_id": pinned]))
        try await waitUntil { h.session[pinned]?.archived == true }
        #expect(h.store.selectedSession == pinned)
        #expect(h.live != nil)
        try await h.peer.write(event("session/destroyed", ["session_id": pinned]))
        try await waitUntil { h.session[pinned] == nil }
        #expect(h.store.selectedSession == nil)
        guard case .none = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
    }

    @Test func eventsChangeTheListing() async throws {
        // The listing without the sessions the stream creates.
        let listing = try editedListing {
            $0.filter { ![pinned, "archived"].contains($0["session_id"] as! String) }
        }
        let h = try Harness()
        try await h.connect(listing)
        // A label after the stream marks the end of it.
        try await h.peer.write(fixture("stream.jsonl") + [event("session/labeled", ["session_id": "child", "label": "End"])])
        try await waitUntil { h.session["child"]?.label == "End" }
        #expect(h.session["archived"]?.archived == true && h.session["destroyed"] == nil)
        #expect(h.store.listing?.order[workspace] == [top, "child", "grandchild", pinned, "archived"])
        #expect(h.session[pinned]?.label == "List and Format a Sample")
        #expect(h.session[pinned]?.pinned == true)
        #expect(h.session[pinned]?.state == .idle)
        try await h.peer.write([
            update(pinned, ["type": "state", "state": "running"]),
            event("session/unpinned", ["session_id": pinned]),
            event("session/labeled", ["session_id": pinned, "label": "Relabeled"]),
        ])
        try await waitUntil { h.session[pinned]?.label == "Relabeled" }
        #expect(h.session[pinned]?.state == .running)
        #expect(h.session[pinned]?.pinned == false)
        try await h.peer.write([
            update(pinned, ["type": "parked"]),
            event("session/unarchived", ["session_id": "archived"]),
        ])
        try await waitUntil { h.session["archived"]?.archived == false }
        #expect(h.session[pinned]?.state == .parked)
    }

    // MARK: Chat

    // sentPrompt sends text with images attached and returns the request's ID.
    private func sentPrompt(_ h: Harness, _ text: String = "Go.", images: [Data] = []) async throws -> Int {
        h.store.setDraft(pinned, text)
        if !images.isEmpty { h.store.attach(pinned, .success(images)) }
        let attached = h.store.chat(pinned).images.map { $0.data.base64EncodedString() }
        h.store.send(pinned)
        let request = try await h.peer.request()
        #expect(request.method == "session/send")
        #expect(request.params["session_id"] as? String == pinned)
        #expect(request.params["text"] as? String == text)
        #expect(request.params["images"] as? [String] == (attached.isEmpty ? nil : attached))
        #expect(request.params["message_id"] == nil)
        return request.id
    }

    @Test func sendClearsTheDraftAndTheUpdateSettlesIt() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        #expect(h.store.canSend(pinned) == false)
        h.store.setDraft(pinned, "Go.")
        #expect(h.store.canSend(pinned))
        h.store.attach(pinned, .success([Data("not an image".utf8)]))
        #expect(h.store.chat(pinned).error == AttachError.notImages.message)
        #expect(h.store.chat(pinned).images.isEmpty)
        h.store.attach(pinned, .success([gif, png]))
        h.store.detach(pinned, h.store.chat(pinned).images[0].id)
        #expect(h.store.chat(pinned).acting.isEmpty)
        let request = try await sentPrompt(h)
        let id = "p1"
        let localID = h.store.chat(pinned).outgoing!.id
        #expect(h.store.chat(pinned).acting == [localID])
        #expect(h.store.draft(pinned) == "")
        #expect(h.store.chat(pinned).images.isEmpty)
        #expect(h.store.chat(pinned).error == nil)
        #expect(h.store.chat(pinned).outgoing?.text == "Go.")
        #expect(h.store.chat(pinned).outgoing?.images.map(\.data) == [png])
        #expect(!h.store.canSend(pinned))
        h.store.setDraft(pinned, "More.")
        #expect(!h.store.canSend(pinned), "one request at a time")
        try await h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."]),
            reply(request, ["message_id": id]),
        ])
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.chat(pinned).sent?.messageID == id, "pending until the harness takes it")
        #expect(h.store.chat(pinned).acting == [localID], "the reply does not change the local identity")
        #expect(h.live?.queued.map(\.messageID) == [id])
        try await h.peer.write([
            update(pinned, ["type": "prompt", "message_id": id, "text": "Go."]),
            event("session/labeled", ["session_id": pinned, "label": "Marked"]),
        ])
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.store.chat(pinned).outgoing == nil)
        #expect(h.store.draft(pinned) == "More.")
    }

    @Test func pendingGivesWayToOxdsQueueWhileTheSendIsInFlight() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        let request = try await sentPrompt(h)
        let prompt = try #require(h.store.chat(pinned).outgoing)
        #expect(h.store.chat(pinned).pendingPrompt(queued: h.live!.queued) == prompt)
        try await h.peer.write(update(pinned, ["type": "prompt_queued", "message_id": "p1", "text": "Go."]))
        try await waitUntil { h.live?.queued.map(\.messageID) == ["p1"] }
        #expect(h.store.chat(pinned).request != nil)
        #expect(h.store.chat(pinned).pendingPrompt(queued: h.live!.queued) == nil)
        try await h.peer.write(reply(request, ["message_id": "p1"]))
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.chat(pinned).sent?.messageID == "p1")
        #expect(h.store.chat(pinned).pendingPrompt(queued: h.live!.queued) == nil)
    }

    @Test func refusedSendReturnsTheTextWithTheError() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        let request = try await sentPrompt(h, "/model x", images: [png])
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.setDraft(pinned, "Typed since.")
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        try await h.peer.write(refuse(request, "use configure", code: -32602))
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.draft(pinned) == "/model x\nTyped since.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == "use configure")
        #expect(h.store.chat(pinned).outgoing == nil)
    }

    @Test(arguments: [true, false])
    func cancelledPromptReturnsOnceWhicheverComesFirst(updateFirst: Bool) async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        let request = try await sentPrompt(h, images: [png])
        let id = "p1"
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        try await h.peer.write(update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."]))
        let cancelled = update(pinned, ["type": "prompt_cancelled", "message_id": id])
        try await h.peer.write(updateFirst ? [cancelled, reply(request, ["message_id": id])] : [reply(request, ["message_id": id]), cancelled])
        try await waitUntil { h.store.chat(pinned).request == nil && h.store.chat(pinned).outgoing == nil }
        #expect(h.store.draft(pinned) == "Go.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == nil)
    }

    @Test func draftSurvivesSwitchingAndReconnecting() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setDraft(pinned, "Unsent.")
        h.store.attach(pinned, .success([png]))
        let attached = h.store.chat(pinned).images
        try await h.open(top, history: [])
        #expect(h.store.draft(top) == "")
        #expect(h.store.chat(top).images.isEmpty)
        try await h.open(pinned, history: [])
        #expect(h.store.draft(pinned) == "Unsent.")
        #expect(h.store.chat(pinned).images == attached)
        try await h.reconnect()
        #expect(h.store.draft(pinned) == "Unsent.")
        #expect(h.store.chat(pinned).images == attached)
    }

    @Test func configureShowsTheRequestedValueUntilOxdSaysSo() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        #expect(h.store.settings(pinned)?.model == "claude-haiku-5-5")
        #expect(h.store.canConfigure(pinned))
        h.store.configure(pinned, SettingsPatch(.model, "claude-opus-5-5"))
        let request = try await h.peer.request()
        #expect(request.method == "session/configure")
        #expect(request.params as? [String: String] == ["session_id": pinned, "model": "claude-opus-5-5"])
        #expect(h.store.settings(pinned)?.model == "claude-opus-5-5")
        #expect(h.live?.settings.model == "claude-haiku-5-5")
        #expect(!h.store.canConfigure(pinned))
        try await h.peer.write([
            event("session/configured", [
                "session_id": pinned, "model": "claude-opus-5-5", "effort": "medium", "permission_mode": "manual",
            ]),
            reply(request.id, [String: Any]()),
        ])
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.settings(pinned) == Settings(model: "claude-opus-5-5", effort: "medium", permissionMode: "manual"))
        h.store.configure(pinned, SettingsPatch(.effort, "high"))
        let effort = try await h.peer.request()
        #expect(effort.params as? [String: String] == ["session_id": pinned, "effort": "high"])
        try await h.peer.write(refuse(effort.id, "not accepted"))
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.settings(pinned)?.effort == "medium")
        #expect(h.store.chat(pinned).error == "not accepted")
    }

    @Test func configuredByAnotherClientChangesTheShownSettings() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        try await h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "claude-sonnet-5-5", "effort": "low", "permission_mode": "auto",
        ]))
        try await h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        try await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.store.settings(pinned) == Settings(model: "claude-sonnet-5-5", effort: "low", permissionMode: "auto"))
    }

    @Test func lostConnectionFailsASendAndReturnsItsText() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        _ = try await sentPrompt(h, images: [png])
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        try await h.reconnect()
        #expect(h.store.draft(pinned) == "Go.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == "lost connection to oxd")
        #expect(h.store.chat(pinned).request == nil)
        #expect(!h.store.canSend(pinned), "the transcript is loading")
    }

    @Test(arguments: ["queued", "taken", "dropped"])
    func acceptedPromptReconcilesAtTheNextSnapshot(outcome: String) async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        let request = try await sentPrompt(h)
        let id = "p1"
        try await h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."]),
            reply(request, ["message_id": id]),
        ])
        try await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.chat(pinned).sent?.messageID == id)
        // oxd accepted the prompt and the harness has not taken it; a reconnect
        // asks again.
        try await h.reconnect()
        _ = try await h.peer.request()
        _ = try await h.peer.request()
        let get = try await h.peer.request()
        let input: [String: Any] = ["message_id": id, "text": "Go."]
        switch outcome {
        case "queued": try await h.peer.write(reply(get.id, snapshot(queued: [input])))
        case "taken": try await h.peer.write(reply(get.id, snapshot([["type": "prompt"].merging(input) { a, _ in a }])))
        default:
            // Other prompts, queued and taken, leave this one dropped.
            let taken: [String: Any] = ["type": "prompt", "message_id": "p0", "text": "Earlier."]
            let queued: [String: Any] = ["message_id": "p2", "text": "Later."]
            try await h.peer.write(reply(get.id, snapshot([taken], queued: [queued])))
        }
        try await waitUntil { h.live != nil }
        switch outcome {
        case "queued": #expect(h.store.chat(pinned).sent?.messageID == id)
        case "taken": #expect(h.store.chat(pinned).outgoing == nil && h.store.draft(pinned) == "")
        default: #expect(h.store.chat(pinned).outgoing == nil && h.store.draft(pinned) == "Go.")
        }
    }

    @Test func stopIsOfferedWhileWorkingAndHoldsEverythingElse() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        #expect(!h.store.canStop(pinned))
        try await h.peer.write(update(pinned, ["type": "state", "state": "running"]))
        try await waitUntil { h.session[pinned]?.state == .running }
        #expect(h.store.canStop(pinned))
        #expect(h.store.canConfigure(pinned), "oxd takes a change while a turn runs")
        h.store.setDraft(pinned, "Queued.")
        #expect(h.store.canStop(pinned) && h.store.canSend(pinned), "a draft leaves the turn stoppable")
        let send = try await sentPrompt(h, "Queued.")
        let id = "p1"
        try await h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Queued."]),
            reply(send, ["message_id": id]),
        ])
        try await waitUntil { h.store.chat(pinned).request == nil }
        h.store.interrupt(pinned)
        let stop = try await h.peer.request()
        #expect(stop.method == "session/interrupt")
        #expect(!h.store.canStop(pinned) && !h.store.canSend(pinned) && !h.store.canConfigure(pinned))
        try await h.peer.write([
            update(pinned, ["type": "prompt_cancelled", "message_id": id]),
            update(pinned, ["type": "state", "state": "idle"]),
            reply(stop.id, [String: Any]()),
        ])
        try await waitUntil { h.store.chat(pinned).request == nil && h.session[pinned]?.state == .idle }
        #expect(h.store.draft(pinned) == "Queued.")
        #expect(h.store.canConfigure(pinned))
    }

    @Test func nothingSendsWhileTheQueueHoldsInputOrTheSessionIsArchived() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(pinned)
        let get = try await h.peer.request()
        h.store.setDraft(pinned, "Go.")
        #expect(!h.store.canSend(pinned), "loading")
        try await h.peer.write(reply(get.id, snapshot(queued: [["message_id": "q", "text": "Held."]])))
        try await waitUntil { h.live != nil }
        #expect(!h.store.canSend(pinned), "inputs wait to be taken")
        h.store.send(pinned)
        try await h.peer.write(update(pinned, ["type": "prompt", "message_id": "q", "text": "Held."]))
        try await waitUntil { h.live?.queued.isEmpty == true }
        #expect(h.store.canSend(pinned))
        h.store.setDraft(pinned, " ")
        #expect(!h.store.canSend(pinned), "blank text and no images")
        h.store.attach(pinned, .success([png]))
        #expect(h.store.canSend(pinned), "images with blank text")
        try await h.peer.write(event("session/archived", ["session_id": pinned]))
        try await waitUntil { h.session[pinned]?.archived == true }
        #expect(!h.store.canSend(pinned) && !h.store.canConfigure(pinned))
    }

    @Test func imagesLoadForTheSelectedSession() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [["type": "prompt", "message_id": "m", "text": "", "images": ["a", "b"]]])
        h.store.loadImage("a")
        let a = try await h.peer.request()
        #expect(a.method == "session/image")
        #expect(a.params as? [String: String] == ["session_id": pinned, "image_id": "a"])
        h.store.loadImage("a")
        h.store.loadImage("b")
        let b = try await h.peer.request()
        #expect(b.params["image_id"] as? String == "b", "a second load of a sends nothing")
        try await h.peer.write([
            reply(a.id, ["mime_type": "image/png", "data": png.base64EncodedString()]),
            refuse(b.id, "image not found", code: -32001),
        ])
        try await waitUntil { h.store.image("b").load != nil && h.store.image("b").load != .loading }
        #expect(h.store.image("a").load == .loaded(png, .png))
        #expect(h.store.image("b").load == .failed("image not found"))
        h.store.showImage("a")
        let shown = try #require(h.store.shownImage)
        #expect(shown.pathExtension == "png")
        #expect(try Data(contentsOf: shown) == png)

        // A reply after the selection changed finds nothing, and the shown
        // image closes.
        h.store.loadImage("c")
        let c = try await h.peer.request()
        h.store.select(top)
        #expect(h.store.image("c").load == nil && h.store.shownImage == nil)
        #expect(!FileManager.default.fileExists(atPath: shown.path))
        let get = try await h.peer.request()
        try await h.peer.write([reply(c.id, ["mime_type": "image/png", "data": png.base64EncodedString()]), reply(get.id, snapshot())])
        try await waitUntil { if case .live(top, _) = h.store.transcript { true } else { false } }
        #expect(h.store.image("c").load == nil)

        // A load pending at a lost connection is sent on the next.
        h.store.loadImage("d")
        #expect(try await h.peer.request().params["image_id"] as? String == "d")
        try await h.reconnect()
        let methods = try await h.peer.requests(4)
        let again = methods.first { $0.method == "session/image" }
        #expect(again?.params as? [String: String] == ["session_id": top, "image_id": "d"])
        try await h.peer.write(reply(again!.id, ["mime_type": "image/png", "data": png.base64EncodedString()]))
        try await waitUntil { h.store.image("d").load == .loaded(png, .png) }
    }

    @Test func filesListAndReadForTheSelectedSession() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        let root = try await h.peer.request()
        #expect(root.method == "session/list_folder")
        #expect(root.params as? [String: String] == ["session_id": pinned, "path": ""])
        let changes = try await h.peer.request()
        #expect(changes.method == "session/list_changes")
        #expect(changes.params as? [String: String] == ["session_id": pinned])
        try await h.peer.write([
            reply(root.id, ["entries": [
                ["name": "b.txt", "folder": false], ["name": "src", "folder": true], ["name": "a10.txt", "folder": false],
                ["name": "a9.txt", "folder": false],
            ]]),
            refuse(changes.id, "not a git repository"),
        ])
        try await waitUntil { h.store.folders[""] != nil && h.store.changes != nil }
        #expect(h.store.folders[""] == .value([
            FolderEntry(name: "src", folder: true), FolderEntry(name: "a9.txt", folder: false),
            FolderEntry(name: "a10.txt", folder: false), FolderEntry(name: "b.txt", folder: false),
        ]))
        #expect(h.store.changes == .failed("not a git repository"))

        h.store.setExpanded("src", true)
        let src = try await h.peer.request()
        #expect(src.params["path"] as? String == "src")
        try await h.peer.write(refuse(src.id, "permission denied"))
        try await waitUntil { h.store.folders["src"] != nil }
        #expect(h.store.folders["src"] == .failed("permission denied"))

        // A refresh lists the directory, each expanded folder, and the
        // changes again.
        try await h.peer.write(toolResult(pinned))
        let refreshed = try await h.peer.requests(3)
        #expect(Set(refreshed.map { $0.params["path"] as? String }) == ["", "src", nil])
        try await h.peer.write(refreshed.map { fileReply($0) })
        try await waitUntil { h.store.folders["src"] == .value([]) && h.store.changes != .failed("not a git repository") }

        h.store.showFile("b.txt")
        let read = try await h.peer.request()
        #expect(read.method == "session/read_file")
        #expect(read.params as? [String: String] == ["session_id": pinned, "path": "b.txt"])
        try await h.peer.write(reply(read.id, ["text": "bee\n"]))
        try await waitUntil { h.store.fileText != nil }
        #expect(h.store.openFile == "b.txt" && h.store.fileText == .value("bee\n"))

        // A read for a file closed since finds nothing.
        h.store.showFile("a9.txt")
        let stale = try await h.peer.request()
        h.store.showFile("a10.txt")
        let current = try await h.peer.request()
        try await h.peer.write([
            reply(stale.id, ["text": "nine"]), event("session/labeled", ["session_id": top, "label": "Marked"]),
        ])
        try await waitUntil { h.session[top]?.label == "Marked" }
        #expect(h.store.fileText == nil)
        try await h.peer.write(reply(current.id, ["text": "ten"]))
        try await waitUntil { h.store.fileText != nil }
        #expect(h.store.openFile == "a10.txt" && h.store.fileText == .value("ten"))
        h.store.closeFile()
        #expect(h.store.openFile == nil && h.store.fileText == nil)

        // A read pending at a lost connection is sent on the next.
        h.store.showFile("b.txt")
        _ = try await h.peer.request()
        try await h.reconnect()
        let again = try await h.peer.requests(4).first { $0.method == "session/read_file" }
        #expect(again?.params["path"] as? String == "b.txt")

        // Selecting another session drops the files, and the shown tree
        // lists the new selection's.
        h.store.select(top)
        #expect(h.store.folders.isEmpty && h.store.expanded.isEmpty && h.store.openFile == nil && h.store.changes == nil)
        let selected = try await h.peer.requests(3)
        #expect(selected.map(\.method) == ["session/get", "session/list_folder", "session/list_changes"])
        #expect(selected.allSatisfy { $0.params["session_id"] as? String == top })
    }

    // Refreshes asked for while a listing is in flight send it once more when
    // it settles, and changes equal to those shown are not assigned again.
    @Test func fileRefreshesCoalesce() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        let first = try await h.peer.requests(2)
        let files: [[String: Any]] = [
            ["path": "src/a.go", "status": "added", "added": 3, "removed": 0],
            ["path": "src/b.go", "status": "modified", "added": 1, "removed": 1],
        ]
        try await h.peer.write(
            [toolResult(pinned), toolResult(pinned), toolResult(pinned)]
                + first.map { fileReply($0, branch: "ox/x", files: files) })
        let second = try await h.peer.requests(2)
        let methods: Set<String> = ["session/list_folder", "session/list_changes"]
        #expect(Set(second.map { $0.method }) == methods)
        try await waitUntil { h.store.changes != nil }
        let shown = h.store.changes
        if case .value(let changes) = shown {
            #expect(changes.branch == "ox/x" && changes.added == 4 && changes.removed == 1)
            #expect(changes.statuses == ["src/a.go": .added, "src/b.go": .modified, "src": .modified])
        } else {
            Issue.record("changes are \(String(describing: shown))")
        }

        // The follow-ups' identical replies change nothing the views observe.
        let store: Store = h.store
        let observed = changes {
            _ = store.changes
            _ = store.folders
        }
        try await h.peer.write(second.map { fileReply($0, branch: "ox/x", files: files) } + [toolResult(pinned)])
        let third = try await h.peer.requests(2)
        #expect(Set(third.map { $0.method }) == methods, "the follow-ups settled, so a refresh sends anew")
        #expect(!observed.changed)
    }

    // One changes listing runs at a time, across sessions: one asked for
    // while another session's is in flight is sent once that settles, and the
    // settled one's reply is ignored.
    @Test func oneChangesListingRunsAtATime() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        let first = try await h.peer.requests(2)
        let listing = try #require(first.first { $0.method == "session/list_changes" })
        #expect(listing.params["session_id"] as? String == pinned)

        h.store.select(top)
        let next = try await h.peer.requests(2)
        #expect(Set(next.map { $0.method }) == ["session/get", "session/list_folder"])
        try await h.peer.write(fileReply(listing, files: [["path": "a", "status": "added", "added": 1, "removed": 0]]))
        let current = try await h.peer.request()
        #expect(current.method == "session/list_changes")
        #expect(current.params["session_id"] as? String == top)
        #expect(h.store.changes == nil, "the other session's listing is ignored")
    }

    // While the file tree is hidden, neither the selection, a tool result,
    // nor a turn's end lists it; a file read is still sent. Coming on screen
    // lists it.
    @Test func aHiddenTreeListsNothing() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        try await h.peer.write([
            toolResult(pinned), update(pinned, ["type": "state", "state": "running"]),
            update(pinned, ["type": "state", "state": "idle"]),
        ])
        try await waitUntil { h.session[pinned]?.state == .idle }
        h.store.showFile("a.txt")
        #expect(try await h.peer.request().method == "session/read_file", "no listing was sent before the read")

        h.store.setFileTreeShown(true)
        let shown = try await h.peer.requests(2)
        #expect(Set(shown.map { $0.method }) == ["session/list_folder", "session/list_changes"])
    }

    // Hiding the file tree drops a refresh asked for while its listings are
    // in flight, and a reconnect sends none of them again; a file read is
    // still sent.
    @Test func aHiddenTreeSendsNoFollowUps() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        let first = try await h.peer.requests(2)
        try await h.peer.write([toolResult(pinned), event("session/labeled", ["session_id": top, "label": "Marked"])])
        try await waitUntil { h.session[top]?.label == "Marked" }
        h.store.setFileTreeShown(false)
        try await h.peer.write(first.map { fileReply($0) })
        try await waitUntil { h.store.folders[""] != nil && h.store.changes != nil }
        h.store.showFile("a.txt")
        #expect(try await h.peer.request().method == "session/read_file", "no follow-up listing was sent")

        h.store.setFileTreeShown(true)
        _ = try await h.peer.requests(2)
        h.store.setFileTreeShown(false)
        try await h.reconnect()
        let resent = try await h.peer.requests(4)
        #expect(Set(resent.map { $0.method }) == ["workspace/list", "harness/list", "session/get", "session/read_file"])
    }

    // A shown file tree's listings the lost connection cut off are sent on
    // the next.
    @Test func aShownTreeListsAgainAfterAReconnect() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        _ = try await h.peer.requests(2)
        try await h.reconnect()
        let resent = try await h.peer.requests(5)
        #expect(
            Set(resent.map { $0.method })
                == ["workspace/list", "harness/list", "session/get", "session/list_folder", "session/list_changes"])
    }

    // While the file tree is shown, the selected session's tool results and
    // the end of its running turn refresh it.
    @Test func fileTreeRefreshesAfterToolResults() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.setFileTreeShown(true)
        try await h.peer.write(h.peer.requests(2).map { fileReply($0) })
        try await h.peer.write(toolResult(pinned))
        let afterTool = try await h.peer.requests(2)
        let methods: Set<String> = ["session/list_folder", "session/list_changes"]
        #expect(Set(afterTool.map { $0.method }) == methods)
        try await h.peer.write(afterTool.map { fileReply($0) })

        // A turn starting refreshes nothing; its end does.
        try await h.peer.write(update(pinned, ["type": "state", "state": "running"]))
        try await waitUntil { h.session[pinned]?.state == .running }
        try await h.peer.write(update(pinned, ["type": "state", "state": "idle"]))
        let afterTurn = try await h.peer.requests(2)
        #expect(Set(afterTurn.map { $0.method }) == methods)
    }

    // A keystroke changes only the draft, so the views that read the
    // session's chat, approvals, and actions stay as they are.
    @Test func typingChangesOnlyTheDraft() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.attach(pinned, .success([png]))
        let store: Store = h.store
        let others = changes {
            _ = store.chat(pinned)
            _ = store.awaiting(pinned)
            _ = store.canStop(pinned)
        }
        let draft = changes { _ = store.draft(pinned) }
        h.store.setDraft(pinned, "Typed.")
        #expect(!others.changed)
        #expect(draft.changed)
    }

    // A stored image's load changes only that image.
    @Test func anImageLoadChangesOnlyItsImage() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(pinned)
        let store: Store = h.store
        let a = changes { _ = store.image("a").load }
        let b = changes { _ = store.image("b").load }
        h.store.loadImage("b")
        #expect(!a.changed)
        #expect(b.changed)
    }

    @Test func destroyingASessionRemovesItsChat() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.setDraft(pinned, "Unsent.")
        h.store.attach(pinned, .success([png]))
        #expect(h.store.chats[pinned] != nil)
        try await h.peer.write(event("session/destroyed", ["session_id": pinned]))
        try await waitUntil { h.session[pinned] == nil }
        #expect(h.store.chats[pinned] == nil)
        #expect(h.store.draft(pinned) == "")
    }

    @Test func connectionsAskOnlyForTheListsAndTheSelectedSession() async throws {
        let h = try Harness()
        h.store.start()
        h.store.select(pinned)
        try await waitUntil { if case .up = h.store.link { true } else { false } }
        try #require([try await h.peer.request().method, try await h.peer.request().method] == ["workspace/list", "harness/list"])
        #expect(try await h.peer.request().method == "session/get")
        try await h.reconnect()
        #expect([try await h.peer.request().method, try await h.peer.request().method, try await h.peer.request().method]
            == ["workspace/list", "harness/list", "session/get"])
    }

    // MARK: Approvals

    private func waiting(_ h: Harness, _ session: String = pinned) -> [String] { h.store.waiting(session).map(\.id) }

    @Test func pendingApprovalsComeFromTheSnapshotAndUpdates() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        #expect(waiting(h) == ["a"])
        try await h.peer.write(asked(pinned, "b"))
        try await waitUntil { waiting(h) == ["a", "b"] }
        try await h.peer.write([ended(pinned, "a"), ended(pinned, "b", "approval_cancelled")])
        try await waitUntil { waiting(h).isEmpty }
    }

    @Test func toolWaitsWhileItsApprovalWaitsOnTheUser() async throws {
        let h = try Harness()
        try await h.connect()
        let use: [String: Any] = [
            "type": "tool_use", "tool_use_id": "toolu_1", "tool_name": "Bash", "input": ["command": "ls"],
        ]
        try await h.open(pinned, history: [prompt("Go."), use], approvals: [approvalFields("a", toolUseID: "toolu_1")])
        func status() -> Tool.Status? {
            guard case .tool(let tool)? = h.live?.rows.last?.kind else { return nil }
            return tool.status(awaiting: h.store.awaiting(pinned))
        }
        #expect(h.store.awaiting(pinned) == ["toolu_1"])
        #expect(status() == .waiting)
        let a = h.store.waiting(pinned)[0]
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        let request = try await h.peer.request()
        #expect(h.store.awaiting(pinned).isEmpty)
        #expect(status() == .running, "the row leaves waiting with the card")
        try await h.peer.write(refuse(request.id, "approval is no longer pending"))
        try await waitUntil { h.store.chat(pinned).error != nil }
        #expect(status() == .waiting, "a refused answer returns the row to waiting")
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        let retry = try await h.peer.request()
        try await h.peer.write([
            reply(retry.id, [String: Any]()), ended(pinned, "a"),
            update(pinned, ["type": "tool_result", "tool_use_id": "toolu_1", "result": ["text": "", "is_error": false]]),
        ])
        try await waitUntil { status() == .done }
        #expect(h.store.awaiting(pinned).isEmpty)
    }

    private func approval(_ id: String = "a") -> Approval { Approval(id: id, tool: "Bash", input: ["command": .string("ls")]) }

    @Test func submitSendsTheAnswerAndHidesTheApprovalWhileInFlight() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        #expect(h.store.chat(pinned).acting.isEmpty)
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        #expect(h.store.chat(pinned).acting == ["a"])
        let request = try await h.peer.request()
        #expect(request.method == "session/approve")
        #expect(request.params["session_id"] as? String == pinned)
        #expect(request.params["request_id"] as? String == "a")
        let response = request.params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "allow")
        #expect((response["updatedInput"] as! [String: Any])["command"] as? String == "ls")
        #expect(waiting(h).isEmpty)
        #expect(!h.store.canAnswer(pinned, a), "one answer in flight per approval")
        h.store.answer(pinned, a, .deny(message: "No."))
        try await h.peer.write(reply(request.id, [String: Any]()))
        try await h.peer.write(ended(pinned, "a"))
        try await waitUntil { h.store.chat(pinned).answering.isEmpty && h.live?.approvals.isEmpty == true }
        #expect(waiting(h).isEmpty)
        #expect(h.store.chat(pinned).error == nil)
    }

    @Test func aReplyBeforeOrAfterTheAnsweredUpdateSettlesTheSame() async throws {
        for replyFirst in [true, false] {
            let h = try Harness()
            try await h.connect()
            try await h.open(pinned, history: [], approvals: [approvalFields("a")])
            h.store.answer(pinned, h.store.waiting(pinned)[0], .deny(message: "No."))
            let request = try await h.peer.request()
            let lines = [reply(request.id, [String: Any]()), ended(pinned, "a")]
            try await h.peer.write(replyFirst ? lines : lines.reversed())
            try await waitUntil { h.live?.approvals.isEmpty == true && h.store.chat(pinned).answering.isEmpty }
            #expect(waiting(h).isEmpty)
            #expect(h.store.chat(pinned).drafts.isEmpty)
        }
    }

    @Test func aRefusedAnswerReturnsTheApprovalWithItsDraftAndTheError() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Use rg.")
        h.store.setDraft(pinned, a, draft)
        h.store.answer(pinned, a, draft.denial)
        let request = try await h.peer.request()
        try await h.peer.write(refuse(request.id, "approval is no longer pending", code: -32003))
        try await waitUntil { h.store.chat(pinned).error != nil }
        #expect(h.store.chat(pinned).error == "approval is no longer pending")
        #expect(waiting(h) == ["a"])
        #expect(h.store.draft(pinned, a) == draft)
    }

    @Test func draftsSurviveSelectingAwayAndBack() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Not yet.")
        h.store.setDraft(pinned, a, draft)
        try await h.open(top, history: [])
        #expect(h.store.waiting(pinned).isEmpty)
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        #expect(h.store.draft(pinned, a) == draft)
    }

    @Test func answeredElsewhereRemovesTheApprovalAndItsDraft() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Wait.")
        h.store.setDraft(pinned, a, draft)
        try await h.peer.write(ended(pinned, "a"))
        try await waitUntil { waiting(h).isEmpty }
        #expect(h.store.chat(pinned).drafts.isEmpty)
        #expect(h.store.chat(pinned).acting.isEmpty, "an answer made elsewhere is not the user acting here")
        h.store.answer(pinned, a, .deny(message: "Late."))
        #expect(h.store.chat(pinned).answering.isEmpty, "a gone approval is not answered")
    }

    @Test func endForAnUnloadedSessionRemovesItsDraft() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        h.store.setDraft(pinned, a, ApprovalDraft())
        try await h.open(top, history: [])
        try await h.peer.write(ended(pinned, "a"))
        try await h.peer.write(event("session/labeled", ["session_id": top, "label": "Marked"]))
        try await waitUntil { h.session[top]?.label == "Marked" }
        #expect(h.store.chat(pinned).drafts.isEmpty)
    }

    @Test func aLostConnectionReturnsAnswersInFlightAndReloadReconciles() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        let a = h.store.waiting(pinned)[0]
        let b = h.store.waiting(pinned)[1]
        h.store.setDraft(pinned, a, ApprovalDraft())
        h.store.setDraft(pinned, b, ApprovalDraft())
        h.store.answer(pinned, a, .deny(message: "No."))
        h.store.answer(pinned, b, .deny(message: "No."))
        #expect(try await h.peer.request().method == "session/approve")
        #expect(try await h.peer.request().method == "session/approve")
        #expect(waiting(h).isEmpty)
        try await h.reconnect()
        #expect(h.store.chat(pinned).answering.isEmpty)
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        let get = try await h.peer.request()
        try await h.peer.write([
            reply(list.id, listingFixture), reply(catalog.id, catalogFixture),
            reply(get.id, snapshot(approvals: [approvalFields("b")])),
        ])
        try await waitUntil { h.live?.approvals.map(\.id) == ["b"] }
        #expect(waiting(h) == ["b"], "a stays gone and b is still pending")
        #expect(h.store.chat(pinned).drafts.keys.sorted() == ["b"])
    }

    @Test(arguments: [false, true])
    func suspendingSettlesAnApprovalAnswerBeforeReconnect(accepted: Bool) async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let approval = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Use rg.")
        h.store.setDraft(pinned, approval, draft)
        h.store.answer(pinned, approval, .deny(message: "Use rg."))
        let answer = try await h.peer.request()
        #expect(answer.method == "session/approve")
        if accepted {
            try await h.peer.write(reply(answer.id, [String: Any]()))
            try await waitUntil { h.store.chat(pinned).answering[approval.id] == .accepted }
        }

        h.store.suspend()
        #expect(h.store.chat(pinned).answering.isEmpty)
        #expect(h.store.chat(pinned).error == (accepted ? nil : "lost connection to oxd"))
        try await h.start()
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        let get = try await h.peer.request()
        #expect([list.method, catalog.method, get.method] == ["workspace/list", "harness/list", "session/get"])
        try await h.peer.write([
            reply(list.id, listingFixture), reply(catalog.id, catalogFixture),
            reply(get.id, snapshot(approvals: accepted ? [] : [approvalFields("a")])),
        ])
        try await waitUntil { h.live != nil }
        #expect(waiting(h) == (accepted ? [] : ["a"]))
        #expect(h.store.chat(pinned).drafts[approval.id] == (accepted ? nil : draft))
        #expect(h.store.chat(pinned).error == (accepted ? nil : "lost connection to oxd"))
        h.store.openNewSession()
        #expect(try await h.peer.request().method == "workspace/get", "reconnect does not resend the approval")
    }

    @Test func twoApprovalsAreAnsweredIndependently() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        let all = h.store.waiting(pinned)
        h.store.answer(pinned, all[0], .deny(message: "One."))
        h.store.answer(pinned, all[1], .deny(message: "Two."))
        let first = try await h.peer.request()
        let second = try await h.peer.request()
        #expect([first, second].map { $0.params["request_id"] as? String } == ["a", "b"])
        try await h.peer.write(refuse(first.id, "gone", code: -32003))
        try await h.peer.write([reply(second.id, [String: Any]()), ended(pinned, "b")])
        try await waitUntil { h.live?.approvals.map(\.id) == ["a"] }
        #expect(waiting(h) == ["a"])
    }

    @Test func approvalsNotifyWhenTheUserIsElsewhere() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.frontmost = true
        try await h.peer.write(asked(top, "a", "Bash", ["command": "rm -rf x"]))
        try await waitUntil { !h.notices.posted.isEmpty }
        let label = h.session[top]!.label
        #expect(h.notices.posted == [Notice(sessionID: top, key: .approval("a"), title: label, body: "Allow Bash? rm -rf x")])
        h.store.frontmost = false
        try await h.open(pinned, history: [])
        try await h.peer.write(asked(pinned, "b"))
        try await waitUntil { h.notices.posted.count == 2 }
        #expect(h.notices.posted[1].key == .approval("b"), "not frontmost: the selected session notifies too")
    }

    @Test func approvalsDoNotNotifyForWhatTheUserSees() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("pending")])
        h.store.frontmost = true
        try await h.peer.write([
            asked(pinned, "seen"),
            asked(top, "dup"),
            asked(top, "dup"),
            event("session/archived", ["session_id": "child"]),
            asked("child", "archived"),
            asked("unknown", "stranger"),
            asked(top, "last"),
        ])
        try await waitUntil { h.notices.posted.count == 2 }
        #expect(h.notices.posted.map(\.key) == [.approval("dup"), .approval("last")])
    }

    @Test func notificationsWithdrawWhenTheApprovalEnds() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.peer.write([asked(top, "a"), asked(top, "b")])
        try await waitUntil { h.notices.posted.count == 2 }
        try await h.peer.write([ended(top, "a"), ended(top, "b", "approval_cancelled"), ended(top, "never")])
        try await waitUntil { h.notices.withdrawn.count == 2 }
        #expect(h.notices.withdrawn == [.approval("a"), .approval("b")])

        // Approvals that end while the link is down: the next listing shows
        // their session gone or no longer requiring action.
        try await h.peer.write([asked(top, "c"), asked(pinned, "d"), asked("grandchild", "e")])
        try await waitUntil { h.notices.posted.count == 5 }
        try await h.reconnect()
        let listing = try editedListing {
            $0.compactMap { (fields: [String: Any]) -> [String: Any]? in
                var session = fields
                switch session["session_id"] as! String {
                case pinned: return nil
                case top: session["state"] = "requires_action"
                default: break
                }
                return session
            }
        }
        let list = try await h.peer.request()
        #expect(list.method == "workspace/list")
        try await h.peer.write(reply(list.id, listing))
        let catalog = try await h.peer.request()
        #expect(catalog.method == "harness/list")
        try await h.peer.write(reply(catalog.id, catalogFixture))
        try await waitUntil { h.notices.withdrawn.count == 4 }
        #expect(Set(h.notices.withdrawn.dropFirst(2)) == [.approval("d"), .approval("e")])
    }

    @Test func destroyingASessionWithdrawsItsNotifications() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.peer.write([asked(top, "a"), asked(pinned, "b")])
        try await waitUntil { h.notices.posted.count == 2 }
        try await h.peer.write(event("session/destroyed", ["session_id": top]))
        try await waitUntil { !h.notices.withdrawn.isEmpty }
        #expect(h.notices.withdrawn == [.approval("a")])
    }

    // unread is a session/unread line.
    private func unread(_ session: String, _ position: Int) -> String {
        event("session/unread", ["session_id": session, "unread": position])
    }

    // markRead waits until the store holds a session/mark_read of session
    // through position in flight, then reads that request and returns its ID.
    @discardableResult
    private func markRead(_ h: Harness, _ session: String, through position: Int) async throws -> Int {
        try await waitUntil { h.store.marking.contains(MarkRead(session: session, through: Int64(position))) }
        let request = try await h.peer.request()
        #expect(request.method == "session/mark_read")
        #expect(request.params["session_id"] as? String == session)
        #expect(request.params["through"] as? Int == position)
        return request.id
    }

    @Test func aTurnThatEndsMarksTheSessionUnreadUntilItIsSeen() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.peer.write(unread(top, 10))
        try await waitUntil { h.session[top]?.unread == 10 }
        #expect(h.store.isUnread(top))
        #expect(!h.store.isUnread(pinned))

        // Selected, live, and in front: oxd hears the position at once, and
        // the mark is gone while the request is in flight.
        h.store.frontmost = true
        try await h.open(top, history: [])
        let id = try await markRead(h, top, through: 10)
        try await waitUntil { !h.store.isUnread(top) }
        #expect(h.session[top]?.unread == 10, "the listing keeps oxd's position until oxd says otherwise")
        try await h.peer.write([event("session/read", ["session_id": top]), reply(id, [String: Any]())])
        try await waitUntil { h.session[top]?.unread == nil && h.store.marking.isEmpty }
        #expect(!h.store.isUnread(top))

        // A later turn in the session on screen is marked as it arrives.
        try await h.peer.write(unread(top, 20))
        try await markRead(h, top, through: 20)
        try await waitUntil { !h.store.isUnread(top) }
    }

    @Test func aSessionOnScreenIsReadOnlyWhenTheAppIsInFrontAndItsTranscriptIsLive() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.peer.write(unread(top, 10))
        try await waitUntil { h.session[top]?.unread == 10 }

        // Selected but not in front: nothing is sent.
        try await h.open(top, history: [])
        #expect(h.store.isUnread(top))
        h.store.frontmost = true
        let id = try await markRead(h, top, through: 10)

        // The same position is not sent twice; a refusal ends the request and
        // leaves the mark until something decides again.
        try await h.peer.write(unread(top, 10))
        try await h.peer.write(refuse(id, "gone", code: -32001))
        try await waitUntil { h.store.marking.isEmpty }
        #expect(h.store.isUnread(top))

        // Not selected: nothing is sent.
        h.store.frontmost = false
        h.store.select(nil)
        h.store.frontmost = true
        h.store.openNewSession()
        #expect(try await h.peer.request().method == "workspace/get", "no mark_read for a session that is not on screen")
    }

    @Test func aTurnNotifiesWhileTheAppIsNotInFrontAndReadingWithdrawsIt() async throws {
        let h = try Harness()
        try await h.connect()
        let label = h.session[top]!.label
        try await h.open(top, history: [])
        try await h.peer.write(unread(top, 10))
        try await waitUntil { !h.notices.posted.isEmpty }
        #expect(h.notices.posted == [Notice(sessionID: top, key: .turn(top), title: label, body: "Turn ended")])
        #expect(h.store.marking.isEmpty, "not in front: the session is not marked read")

        // A later turn replaces the notice under the same key.
        try await h.peer.write(unread(top, 20))
        try await waitUntil { h.notices.posted.count == 2 }
        #expect(h.notices.posted.map(\.key) == [.turn(top), .turn(top)])

        // Coming to the front reads the session on screen.
        h.store.frontmost = true
        try await markRead(h, top, through: 20)
        try await h.peer.write(event("session/read", ["session_id": top]))
        try await waitUntil { h.notices.withdrawn == [.turn(top)] }
        #expect(h.session[top]?.unread == nil)

        // In front, a session on screen or not posts nothing for its turn.
        try await h.peer.write(unread(pinned, 30))
        try await h.peer.write(unread(top, 40))
        try await markRead(h, top, through: 40)
        #expect(h.notices.posted.count == 2)
        #expect(h.session[pinned]?.unread == 30)
    }

    @Test func aListingDecidesWhatIsUnreadAndWhatToWithdraw() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.peer.write([unread(top, 10), unread(pinned, 11)])
        try await waitUntil { h.notices.posted.count == 2 }
        try await h.peer.write([asked(top, "a")])
        try await waitUntil { h.notices.posted.count == 3 }

        // Sessions that are unread when the link comes back post nothing, and
        // a session read on another device withdraws its notice. An approval
        // of a session that no longer requires action withdraws its notice.
        try await h.reconnect()
        let listing = try editedListing {
            $0.map { (fields: [String: Any]) -> [String: Any] in
                var session = fields
                switch session["session_id"] as! String {
                case top: session["unread"] = nil
                case pinned: session["unread"] = 11
                case "grandchild": session["unread"] = 12
                default: break
                }
                return session
            }
        }
        let list = try await h.peer.request()
        #expect(list.method == "workspace/list")
        try await h.peer.write(reply(list.id, listing))
        let catalog = try await h.peer.request()
        try await h.peer.write(reply(catalog.id, catalogFixture))
        try await waitUntil { h.notices.withdrawn.count == 2 }
        #expect(Set(h.notices.withdrawn) == [.turn(top), .approval("a")])
        #expect(h.notices.posted.count == 3, "unread sessions in a listing post nothing")
        #expect(h.session["grandchild"]?.unread == 12)
        #expect(h.session[pinned]?.unread == 11)
    }

    @Test func aLostConnectionDropsTheMarkAndTheNextListingSendsItAgain() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.frontmost = true
        try await h.peer.write(unread(top, 10))
        try await waitUntil { h.session[top]?.unread == 10 }
        try await h.open(top, history: [])
        try await markRead(h, top, through: 10)
        #expect(!h.store.isUnread(top))

        try await h.reconnect()
        #expect(h.store.marking.isEmpty)
        #expect(h.store.isUnread(top), "the mark returns with the lost request")
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        let get = try await h.peer.request()
        #expect([list.method, catalog.method, get.method] == ["workspace/list", "harness/list", "session/get"])
        try await h.peer.write([
            reply(list.id, try editedListing { $0.map { $0["session_id"] as? String == top ? $0.merging(["unread": 10]) { $1 } : $0 } }),
            reply(catalog.id, catalogFixture), reply(get.id, snapshot()),
        ])
        try await markRead(h, top, through: 10)
        try await waitUntil { !h.store.isUnread(top) }
    }

    // MARK: menu rules

    @Test func settingMenusOfferTheCatalogAndTheCurrentValue() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.settingMenus(pinned).isEmpty)
        try await h.open(pinned, history: [])
        var menus = h.store.settingMenus(pinned)
        #expect(menus.map(\.title) == ["Model", "Effort", "Permission Mode"])
        #expect(menus.map(\.current) == ["claude-haiku-5-5", "low", "manual"])
        #expect(menus[0].choices.map(\.id) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])
        #expect(menus[2].choices.map(\.id) == ["manual", "auto", "yolo"])
        #expect(menus.allSatisfy(\.enabled) && menus.allSatisfy { !$0.pending })
        #expect(menus.map(\.field) == [.model, .effort, .permissionMode])
        try await h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "retired", "effort": "low", "permission_mode": "manual",
        ]))
        try await waitUntil { h.store.settings(pinned)?.model == "retired" }
        menus = h.store.settingMenus(pinned)
        #expect(menus[0].choices.last == Option(id: "retired", name: "retired"))
        #expect(!menus[1].enabled, "an unknown model offers no efforts")
    }

    @Test func settingMenusHoldWhileARequestIsInFlightAndNamePendingField() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        h.store.configure(pinned, SettingsPatch(.permissionMode, "auto"))
        _ = try await h.peer.request()
        let menus = h.store.settingMenus(pinned)
        #expect(menus.allSatisfy { !$0.enabled })
        #expect(menus.map(\.pending) == [false, false, true])
        #expect(menus[2].current == "auto")
    }

    @Test func settingMenusStayEnabledWhileATurnRuns() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        try await h.peer.write(update(pinned, ["type": "state", "state": "running"]))
        try await waitUntil { h.store.isWorking(pinned) }
        let menus = h.store.settingMenus(pinned)
        #expect(menus[0].enabled && menus[2].enabled)
    }

    @Test func aPendingChangeShowsTheChosenValueAndMarksItsMenus() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        try await h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "claude-haiku-5-5", "effort": "low", "permission_mode": "manual",
            "pending": ["model": "claude-opus-5-5", "effort": "medium"],
        ]))
        try await waitUntil { h.live?.pending != nil }
        #expect(h.store.settings(pinned) == Settings(model: "claude-opus-5-5", effort: "medium", permissionMode: "manual"))
        #expect(h.live?.settings.model == "claude-haiku-5-5")
        var menus = h.store.settingMenus(pinned)
        #expect(menus.map(\.pending) == [true, true, false])
        #expect(menus[0].current == "claude-opus-5-5")
        try await h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "claude-opus-5-5", "effort": "medium", "permission_mode": "manual",
        ]))
        try await waitUntil { h.live?.pending == nil }
        menus = h.store.settingMenus(pinned)
        #expect(menus.map(\.pending) == [false, false, false])
        #expect(h.store.settings(pinned) == Settings(model: "claude-opus-5-5", effort: "medium", permissionMode: "manual"))
    }

    @Test func aPendingChangeInTheSnapshotShowsTheChosenValue() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select(pinned)
        let get = try await h.peer.request()
        var result = snapshot()
        result["pending"] = ["model": "claude-haiku-5-5", "effort": "high"]
        try await h.peer.write(reply(get.id, result))
        try await waitUntil { h.live != nil }
        #expect(h.store.settings(pinned)?.effort == "high")
        #expect(h.store.settingMenus(pinned).map(\.pending) == [false, true, false])
    }

    @Test func aFailedChangeShowsItsError() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [])
        try await h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "claude-haiku-5-5", "effort": "low", "permission_mode": "manual",
            "error": "Claude refused control request (error): Unsupported model",
        ]))
        try await waitUntil { h.store.chat(pinned).error != nil }
        #expect(h.store.chat(pinned).error == "Claude refused control request (error): Unsupported model")
        #expect(h.store.settings(pinned)?.model == "claude-haiku-5-5")
    }

    @Test func frontIsTheFirstWaitingApproval() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.front(pinned) == nil)
        try await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        #expect(h.store.front(pinned)?.id == "a")
        let a = h.store.front(pinned)!
        h.store.deny(pinned, a)
        _ = try await h.peer.request()
        #expect(h.store.front(pinned)?.id == "b")
    }

    @Test func aPromptSendsWhileAnApprovalWaits() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(top, history: [], approvals: [approvalFields("a")])
        h.store.setDraft(top, "/")
        let list = try await h.peer.request()
        #expect(list.method == "skill/list")
        try await h.peer.write(reply(list.id, ["skills": [["name": "echo"]]]))
        try await waitUntil { h.store.skills.count == 1 }
        #expect(h.store.offeredSkills(top).map(\.name) == ["echo"])
        h.store.setDraft(top, "Also check the tests.")
        #expect(h.store.canSend(top))
        h.store.send(top)
        let send = try await h.peer.request()
        #expect(send.method == "session/send")
        #expect(send.params["text"] as? String == "Also check the tests.")
        #expect(h.store.front(top)?.id == "a", "the approval still waits")
    }

    // Before the catalog arrives, an Ox tool's row shows its raw name and its
    // approval cannot be allowed; once it arrives, the row shows its label
    // and the approval shows the whole request.
    @Test func oxToolsWaitForTheCatalog() async throws {
        let h = try Harness()
        try await h.start()
        let list = try await h.peer.request()
        try await h.peer.write(reply(list.id, listingFixture))
        let catalog = try await h.peer.request()
        #expect(catalog.method == "harness/list")
        try await waitUntil { h.store.listing != nil }
        let tool = "mcp__ox__create_top_level_session"
        let input: [String: Any] = ["title": "Fix it", "message": "Go"]
        let use: [String: Any] = ["type": "tool_use", "tool_use_id": "toolu_1", "tool_name": tool, "input": input]
        try await h.open(pinned, history: [prompt("Go."), use], approvals: [approvalFields("a", tool, input, toolUseID: "toolu_1")])
        let a = h.store.front(pinned)!
        let label = { h.live?.rows.compactMap { if case .tool(let t) = $0.kind { t.label(h.store.oxTools) } else { nil } } }
        #expect(label() == [tool])
        #expect(h.store.canAnswer(pinned, a) && !h.store.canAllow(pinned, a))
        try await h.peer.write(reply(catalog.id, catalogFixture))
        try await waitUntil { h.store.catalog != nil }
        #expect(label() == ["CreateTopLevelSession"])
        #expect(h.store.canAllow(pinned, a))
        #expect(a.detail(h.store.oxTools)?.hasSuffix("\n\nGo") == true)
    }

    @Test func allowAndDenyFollowTheCardsDraft() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.front(pinned)!
        #expect(h.store.canAllow(pinned, a) && h.store.canAnswer(pinned, a))
        h.store.setDraft(pinned, a, ApprovalDraft(reply: "Use rg."))
        #expect(!h.store.canAllow(pinned, a), "a typed reply only denies")
        h.store.allow(pinned, a)
        h.store.deny(pinned, a)
        let request = try await h.peer.request()
        let response = request.params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "deny")
        #expect(response["message"] as? String == "Use rg.")
        #expect(!h.store.canAnswer(pinned, a), "one answer in flight")
        h.store.allow(pinned, a)
    }

    @Test func allowSendsTheCallsInput() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a", "Bash", ["command": "ls -la"])])
        h.store.allow(pinned, h.store.front(pinned)!)
        let response = try await h.peer.request().params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "allow")
        #expect(response["updatedInput"] as? [String: String] == ["command": "ls -la"])
    }

    @Test func denyDeclinesAFormAndAllowIsUnavailable() async throws {
        let h = try Harness()
        try await h.connect()
        let input: [String: Any] = [
            "questions": [["question": "Which?", "header": "H", "options": [["label": "A", "description": "a"]], "multiSelect": false]],
        ]
        try await h.open(pinned, history: [], approvals: [approvalFields("q", "AskUserQuestion", input)])
        let form = h.store.front(pinned)!
        #expect(form.questions != nil)
        #expect(!h.store.canAllow(pinned, form))
        h.store.deny(pinned, form)
        let response = try await h.peer.request().params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "deny")
        #expect(response["message"] as? String == "User declined to answer")
    }

    @Test func nothingAnswersWhileTheLinkIsDown() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.front(pinned)!
        h.peer.close()
        try await waitUntil { if case .down = h.store.link { true } else { false } }
        #expect(!h.store.canAllow(pinned, a) && !h.store.canAnswer(pinned, a))
    }

    @Test func nextAndPreviousSessionStepThroughTheShownSection() async throws {
        let h = try Harness()
        try await h.connect()
        let archived = "archived"
        let child = "child"
        let grandchild = "grandchild"
        let listed = [pinned, top, child, grandchild].map { SidebarRow(group: .workspace(workspace), session: $0) }
        let last = SidebarRow(group: .archivedWorkspace(workspace), session: archived)
        let groups = h.store.sessionGroups
        #expect(h.store.section == .workspaces, "the sidebar opens on Workspaces")
        h.store.toggleFamily(listed[1])
        h.store.toggleFamily(listed[2])
        #expect(sidebarOrder(groups, section: .workspaces, collapsed: [], open: h.store.openFamilies) == listed)
        #expect(sidebarOrder(groups, section: .archived, collapsed: []) == [last])
        h.store.selectNext()
        #expect(h.store.selectedRow == listed[0], "no selection starts at the top")
        #expect(h.store.sidebarNeighbors.previous == nil)
        _ = try await h.peer.request()
        h.store.select(row: listed[3])
        #expect(h.store.sidebarNeighbors.next == nil, "next stops at the end of the section")
        h.store.selectPrevious()
        #expect(h.store.selectedRow == listed[2])
        h.store.section = .archived
        h.store.selectNext()
        #expect(h.store.selectedSession == archived)
        #expect(h.store.sidebarNeighbors == (nil, nil))
    }

    @Test func aSelectedRowStaysSelectedFromWorkspacesToActive() async throws {
        let h = try Harness()
        try await h.connect()
        let row = SidebarRow(group: .workspace(workspace), session: top)
        h.store.select(row: row)
        h.store.section = .active
        #expect(h.store.selectedRow == row)
    }

    @Test func aChosenRowTheSectionStopsShowingStaysSelected() async throws {
        let h = try Harness()
        try await h.connect()
        let row = SidebarRow(group: .archivedWorkspace(workspace), session: "archived")
        h.store.section = .archived
        h.store.select(row: row)
        h.store.section = .workspaces
        #expect(h.store.selectedRow == row)
        h.store.select(top)
        h.store.section = .archived
        #expect(h.store.selectedRow == nil, "selecting a session forgets the chosen row")
    }

    @Test func aSelectionTheSectionDoesNotShowMovesToItsEnds() async throws {
        let h = try Harness()
        try await h.connect()
        let archived = "archived"
        h.store.section = .archived
        h.store.select(top)
        #expect(h.store.selectedRow == nil)
        h.store.selectNext()
        #expect(h.store.selectedSession == archived)
        h.store.select(top)
        h.store.selectPrevious()
        #expect(h.store.selectedSession == archived)
    }

    @Test func aChosenRowTheSectionDoesNotShowMovesToItsEnds() async throws {
        let h = try Harness()
        try await h.connect()
        let order = sidebarOrder(h.store.sessionGroups, section: .workspaces, collapsed: [])
        let row = SidebarRow(group: .archivedWorkspace(workspace), session: "archived")
        h.store.section = .archived
        h.store.select(row: row)
        h.store.section = .workspaces
        #expect(h.store.selectedRow == row)
        #expect(h.store.sidebarNeighbors == (order.last, order.first))
    }

    // MARK: Skills

    @Test func typingASlashInASessionWhoseHarnessOffersSkillsOffersThemAndChoosingOneFillsTheDraft() async throws {
        let h = try Harness()
        // The catalog contradicts the harnesses' names: Ur offers skills and
        // Claude none.
        try await h.connect(catalog: catalogOfferingSkills(["ur"]))
        try await h.peer.write(event("session/created", [
            "workspace_id": workspace, "session_id": "ur-session", "label": "Ur", "harness": "ur",
            "directory": "/tmp/oxfixture", "state": "parked", "created_at": "2026-12-01T00:00:00Z",
        ]))
        try await waitUntil { h.session["ur-session"] != nil }
        let skills: [String: Any] = ["skills": [["name": "echo", "description": "Echo."], ["name": "review"]]]
        h.store.setDraft("ur-session", "/")
        let first = try await h.peer.request()
        #expect(first.method == "skill/list")
        try await h.peer.write(reply(first.id, skills))
        try await waitUntil { h.store.skills.count == 2 }
        #expect(h.store.offeredSkills("ur-session").map(\.name) == ["echo", "review"])

        h.store.setDraft("ur-session", "/ec")
        #expect(h.store.offeredSkills("ur-session").map(\.name) == ["echo"])
        h.store.chooseSkill("ur-session", h.store.offeredSkills("ur-session")[0])
        #expect(h.store.draft("ur-session") == "/ox:echo ")
        #expect(h.store.offeredSkills("ur-session").isEmpty)

        // A Claude session and a new-session draft with Claude chosen offer
        // none and ask nothing, and narrowing and choosing asked nothing: the
        // next request is the new-session draft's probe.
        h.store.setDraft(top, "/")
        #expect(h.store.offeredSkills(top).isEmpty)
        h.store.openNewSession()
        let probe = try await h.peer.request()
        #expect(probe.method == "workspace/get")
        try await h.peer.write(reply(probe.id, ["repository": false]))
        try await waitUntil { h.store.newSessions.first?.repository == .known(false) }
        #expect(h.store.newSessions.first?.form.harness == "claude")
        h.store.setDraft(draftID(h), "/")
        #expect(h.store.offeredSkills(draftID(h)).isEmpty)

        h.store.setDraft("ur-session", "")
        h.store.setDraft("ur-session", "/")
        let second = try await h.peer.request()
        #expect(second.method == "skill/list")
    }

    // A slash token typed after the listing arrives but before the catalog
    // does asks for the skills once the catalog shows its harness offers them.
    @Test func aSlashTokenTypedBeforeTheCatalogArrivesAsksForSkillsWhenItDoes() async throws {
        let h = try Harness()
        try await h.start()
        let list = try await h.peer.request()
        #expect(list.method == "workspace/list")
        let catalog = try await h.peer.request()
        #expect(catalog.method == "harness/list")
        try await h.peer.write(reply(list.id, listingFixture))
        try await waitUntil { h.store.listing != nil }
        h.store.select(top)
        #expect(try await h.peer.request().method == "session/get")
        h.store.setDraft(top, "/")
        try await h.peer.write(reply(catalog.id, catalogFixture))
        #expect(try await h.peer.request().method == "skill/list")
    }

    // MARK: iPhone pairing

    @Test func loadIPhoneAsksOnceAtATimeAndShowsTheReply() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.iphone == nil)
        h.store.loadIPhone()
        h.store.loadIPhone()
        let first = try await h.peer.request()
        #expect(first.method == "iphone/pairing")
        try await h.peer.write(reply(first.id, ["code": "ox://mac.local:8765"]))
        try await waitUntil { h.store.iphone != nil }
        #expect(h.store.iphone == .value(IPhonePairing(code: "ox://mac.local:8765")))

        // The second call sent nothing, so the next request follows the first.
        h.store.loadIPhone()
        let second = try await h.peer.request()
        #expect(second.method == "iphone/pairing")
        #expect(second.id == first.id + 1)
        try await h.peer.write(refuse(second.id, "Method not found", code: -32601))
        try await waitUntil { h.store.iphone == .failed("Method not found") }
    }

    @Test func loadIPhoneAsksAgainAfterAReconnect() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.loadIPhone()
        #expect(try await h.peer.request().method == "iphone/pairing")
        try await h.reconnect()
        #expect(try await h.peer.request().method == "workspace/list")
        #expect(try await h.peer.request().method == "harness/list")
        h.store.loadIPhone()
        let request = try await h.peer.request()
        #expect(request.method == "iphone/pairing")
        try await h.peer.write(reply(request.id, [:]))
        try await waitUntil { h.store.iphone == .value(IPhonePairing(code: nil)) }
    }

    @Test func unpairIPhonesShowsTheCodeThatReplacesTheOld() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.loadIPhone()
        let load = try await h.peer.request()
        try await h.peer.write(reply(load.id, ["code": "ox://mac.local:8765?secret=old"]))
        try await waitUntil { h.store.iphone != nil }
        h.store.unpairIPhones()
        h.store.unpairIPhones()
        let unpair = try await h.peer.request()
        #expect(unpair.method == "iphone/unpair")
        try await h.peer.write(reply(unpair.id, ["code": "ox://mac.local:8765?secret=new"]))
        try await waitUntil { h.store.iphone == .value(IPhonePairing(code: "ox://mac.local:8765?secret=new")) }
        // The second call sent nothing.
        h.store.loadIPhone()
        #expect(try await h.peer.request().id == unpair.id + 1)
    }

    // MARK: OpenRouter key

    // loadedOpenRouterKey connects and answers openrouter/get with keySet.
    private func loadedOpenRouterKey(keySet: Bool) async throws -> Harness {
        let h = try Harness()
        try await h.connect()
        h.store.loadOpenRouterKey()
        let get = try await h.peer.request()
        #expect(get.method == "openrouter/get")
        try await h.peer.write(reply(get.id, ["key_set": keySet]))
        try await waitUntil { h.store.openRouterKey == .value(keySet ? .present : .absent) }
        return h
    }

    @Test func loadOpenRouterKeyShowsTheReply() async throws {
        _ = try await loadedOpenRouterKey(keySet: true)
        let h = try await loadedOpenRouterKey(keySet: false)
        h.store.loadOpenRouterKey()
        let get = try await h.peer.request()
        try await h.peer.write(refuse(get.id, "keychain: denied"))
        try await waitUntil { h.store.openRouterKey == .failed("keychain: denied") }
    }

    @Test func saveOpenRouterKeyShowsItStoredAtOnce() async throws {
        let h = try await loadedOpenRouterKey(keySet: false)
        h.store.saveOpenRouterKey("k")
        #expect(h.store.openRouterKey == .value(.saving))
        #expect(h.store.openRouterBusy)
        let set = try await h.peer.request()
        #expect(set.method == "openrouter/set")
        #expect(set.params as? [String: String] == ["key": "k"])
        try await h.peer.write(reply(set.id, [String: Any]()))
        try await waitUntil { h.store.openRouterKey == .value(.present) }
        #expect(!h.store.openRouterBusy)
        #expect(h.store.openRouterError == nil)
    }

    @Test func refusedSaveReturnsToAbsentWithTheMessage() async throws {
        let h = try await loadedOpenRouterKey(keySet: false)
        h.store.saveOpenRouterKey("k")
        try await h.peer.write(refuse(try await h.peer.request().id, "keychain: denied"))
        try await waitUntil { h.store.openRouterKey == .value(.absent) }
        #expect(h.store.openRouterError == "keychain: denied")
    }

    @Test func removeOpenRouterKeyShowsItGoneAtOnce() async throws {
        let h = try await loadedOpenRouterKey(keySet: true)
        h.store.removeOpenRouterKey()
        #expect(h.store.openRouterKey == .value(.removing))
        let clear = try await h.peer.request()
        #expect(clear.method == "openrouter/clear")
        try await h.peer.write(reply(clear.id, [String: Any]()))
        try await waitUntil { h.store.openRouterKey == .value(.absent) }

        // A refused removal returns to present with the message.
        let refused = try await loadedOpenRouterKey(keySet: true)
        refused.store.removeOpenRouterKey()
        try await refused.peer.write(refuse(try await refused.peer.request().id, "keychain: denied"))
        try await waitUntil { refused.store.openRouterKey == .value(.present) }
        #expect(refused.store.openRouterError == "keychain: denied")
    }

    @Test func lostConnectionMidSaveReturnsToAbsent() async throws {
        let h = try await loadedOpenRouterKey(keySet: false)
        h.store.saveOpenRouterKey("k")
        #expect(try await h.peer.request().method == "openrouter/set")
        try await h.reconnect()
        #expect(h.store.openRouterKey == .value(.absent))
        #expect(h.store.openRouterError == "lost connection to oxd")
        #expect(!h.store.openRouterBusy)

        // The reload after the reconnect shows whether oxd stored it, and the
        // message goes with the state it explained.
        #expect(try await h.peer.request().method == "workspace/list")
        #expect(try await h.peer.request().method == "harness/list")
        h.store.loadOpenRouterKey()
        let get = try await h.peer.request()
        #expect(get.method == "openrouter/get")
        try await h.peer.write(reply(get.id, ["key_set": true]))
        try await waitUntil { h.store.openRouterKey == .value(.present) }
        #expect(h.store.openRouterError == nil)
    }

    // MARK: New session

    // draftID is the ID of the only new-session draft.
    private func draftID(_ h: Harness) -> String {
        #expect(h.store.newSessions.count == 1)
        return h.store.newSessions.first?.id ?? ""
    }

    // openDraft starts the new-session draft in workspace, answers its
    // workspace/get with repository, and types text.
    private func openDraft(_ h: Harness, repository: Bool, text: String = "Go.") async throws {
        h.store.openNewSession(workspace: workspace)
        let probe = try await h.peer.request()
        #expect(probe.method == "workspace/get")
        #expect(probe.params["workspace_id"] as? String == workspace)
        try await h.peer.write(reply(probe.id, ["repository": repository]))
        try await waitUntil { h.store.newSessions.first?.repository == .known(repository) }
        h.store.setDraft(draftID(h), text)
    }

    // attachToDraft attaches a PNG to the draft's prompt and returns the
    // draft's images.
    private func attachToDraft(_ h: Harness) -> [OxKit.Attachment] {
        h.store.attach(draftID(h), .success([png]))
        return h.store.chat(draftID(h)).images
    }

    private func created(_ session: String, in workspaceID: String = workspace) -> String {
        event("session/created", [
            "workspace_id": workspaceID, "session_id": session, "label": session, "harness": "claude",
            "directory": "/tmp/oxfixture", "state": "parked", "created_at": "2026-12-01T00:00:00Z",
        ])
    }

    // creating starts the draft, creates, and returns the session/create
    // request.
    private func creating(_ h: Harness, repository: Bool = false) async throws -> (id: Int, params: [String: Any]) {
        try await openDraft(h, repository: repository)
        h.store.create(draftID(h))
        let request = try await h.peer.request()
        #expect(request.method == "session/create")
        return (request.id, request.params)
    }

    // listing is the fixture's listing, with a session in its workspace and
    // more workspaces.
    private func listing(adding session: String? = nil, workspaces more: [[String: Any]] = []) throws -> [String: Any] {
        var listing = try editedListing { sessions in
            sessions + (session.map { [[
                "session_id": $0, "label": $0, "harness": "claude", "directory": "/tmp/oxfixture",
                "state": "parked", "created_at": "2026-12-01T00:00:00Z",
            ]] } ?? [])
        }
        listing["workspaces"] = (listing["workspaces"] as! [[String: Any]]) + more
        return listing
    }

    @Test func outsideARepositoryNoWorktreeIsOfferedOrSent() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession()
        #expect(h.store.shownNewSession != nil)
        #expect(h.store.shownNewSession == h.store.newSessions.first)
        let probe = try await h.peer.request()
        let id = draftID(h)
        h.store.setDraft(id, "Go.")
        #expect(!h.store.canCreate(draftID(h)), "the probe has not answered")
        #expect(!h.store.canSend(id))
        try await h.peer.write(reply(probe.id, ["repository": false]))
        try await waitUntil { h.store.newSessions.first?.repository == .known(false) }
        #expect(!h.store.newSessions.first!.offersWorktree)
        h.store.setDraft(id, " \n")
        #expect(!h.store.canCreate(draftID(h)), "blank text")
        #expect(!h.store.canSend(id))
        h.store.setDraft(id, "Go.")
        #expect(h.store.canCreate(draftID(h)))
        #expect(h.store.canSend(id))
        h.store.send(id)
        let request = try await h.peer.request()
        #expect(request.method == "session/create")
        let params = try #require(request.params as? [String: String])
        #expect(params == [
            "workspace_id": workspace, "harness": "claude", "model": "claude-haiku-5-5",
            "effort": "low", "permission_mode": "manual", "text": "Go.",
        ])
        #expect(!h.store.canCreate(draftID(h)), "one creation at a time")
        #expect(!h.store.canSend(id))
    }

    @Test func inARepositoryTheWorktreeChoiceIsSent() async throws {
        let h = try Harness()
        try await h.connect()
        let (_, params) = try await creating(h, repository: true)
        #expect(h.store.newSessions.first!.offersWorktree)
        #expect(params["worktree"] as? Bool == true)
    }

    @Test func changingTheWorkspaceAsksAgain() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        h.store.openNewSession(workspace: workspace)
        let first = try await h.peer.request()
        var form = h.store.newSessions.first!.form
        form.workspaceID = "other"
        h.store.editNewSession(draftID(h), form)
        let second = try await h.peer.request()
        #expect(second.method == "workspace/get")
        #expect(second.params["workspace_id"] as? String == "other")
        try await h.peer.write([
            reply(first.id, ["repository": true]), event("session/labeled", ["session_id": top, "label": "Marked"]),
        ])
        try await waitUntil { h.session[top]?.label == "Marked" }
        #expect(h.store.newSessions.first!.repository == .unknown, "the first workspace's answer is ignored")
        try await h.peer.write(reply(second.id, ["repository": false]))
        try await waitUntil { h.store.newSessions.first!.repository == .known(false) }
    }

    // A creation whose draft ended with its workspace settles nothing in the
    // draft that replaced it.
    @Test func aDroppedDraftsCreationReplyLeavesTheNextDraft() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        let (dropped, _) = try await creating(h)
        try await h.peer.write(event("workspace/removed", ["workspace_id": workspace]))
        try await waitUntil { h.store.newSessions.isEmpty }
        h.store.openNewSession(workspace: "other")
        let probe = try await h.peer.request()
        try await h.peer.write(reply(probe.id, ["repository": false]))
        try await waitUntil { h.store.newSessions.first?.repository == .known(false) }
        h.store.setDraft(draftID(h), "Again.")
        h.store.create(draftID(h))
        let next = try await h.peer.request()
        #expect(next.method == "session/create")
        try await h.peer.write([
            refuse(dropped, "workspace not found"), event("workspace/created", ["workspace_id": "marker", "path": "/tmp/m"]),
        ])
        try await waitUntil { h.store.listing?.order["marker"] != nil }
        #expect(h.store.creating(draftID(h)))
        #expect(h.store.draft(draftID(h)) == "")
        #expect(h.store.chat(draftID(h)).error == nil)
        #expect(h.store.chat(draftID(h)).outgoing?.text == "Again.")
    }

    @Test func aWorkspaceAddedWhileTheDraftShowsBecomesItsWorkspace() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession(workspace: workspace)
        let probe = try await h.peer.request()
        try await h.peer.write(reply(probe.id, ["repository": true]))
        h.store.addWorkspace(path: "/tmp/new")
        let create = try await h.peer.request()
        #expect(create.method == "workspace/create")
        try await h.peer.write([
            event("workspace/created", ["workspace_id": "new", "path": "/tmp/new"]),
            reply(create.id, ["workspace_id": "new"]),
        ])
        try await waitUntil { h.store.newSessions.first?.form.workspaceID == "new" }
        let next = try await h.peer.request()
        #expect(next.method == "workspace/get", "the draft asks about its new workspace")
    }

    @Test func aWorkspaceAddedWhileASessionShowsLeavesTheDraftsWorkspace() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession(workspace: workspace)
        let probe = try await h.peer.request()
        try await h.peer.write(reply(probe.id, ["repository": true]))
        h.store.setDraft(draftID(h), "Go.")
        h.store.select(top)
        _ = try await h.peer.request()
        h.store.addWorkspace(path: "/tmp/new")
        let create = try await h.peer.request()
        try await h.peer.write(reply(create.id, ["workspace_id": "new"]))
        try await waitUntil { h.store.actions.isEmpty }
        #expect(h.store.newSessions.first?.form.workspaceID == workspace)
    }

    @Test func anAttachmentInFlightFollowsTheDraftToItsNewWorkspace() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        try await openDraft(h, repository: false)
        let initial = draftID(h)
        let finish = h.store.beginAttachment(initial)
        var form = h.store.newSessions[0].form
        form.workspaceID = "other"
        h.store.editNewSession(initial, form)
        #expect(try await h.peer.request().params["workspace_id"] as? String == "other")
        finish(.success([png]))

        #expect(h.store.chat(initial).images.map(\.data) == [png])
    }

    @Test func aDiscardedDraftsAttachmentDoesNotReachItsReplacement() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        try await openDraft(h, repository: false)
        let discarded = draftID(h)
        let finish = h.store.beginAttachment(discarded)
        try await h.peer.write(event("workspace/removed", ["workspace_id": workspace]))
        try await waitUntil { h.store.newSessions.isEmpty }
        h.store.openNewSession(workspace: "other")
        #expect(try await h.peer.request().params["workspace_id"] as? String == "other")
        let replacement = draftID(h)
        finish(.success([png]))

        #expect(h.store.chat(replacement).images.isEmpty)
        #expect(h.store.chats[discarded] == nil)
    }

    @Test func allProviderLoadsStartBeforeTheDropReturnsAndAttachInOrder() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let first = ControlledImageProvider()
        let second = ControlledImageProvider()

        loadImageProviders([first, second], completion: h.store.beginAttachment(draftID(h)))

        try #require(first.started && second.started)
        second.finish(gif)
        first.finish(png)
        try await waitUntil { h.store.chat(draftID(h)).images.count == 2 }
        #expect(h.store.chat(draftID(h)).images.map(\.data) == [png, gif])
    }

    @Test func aProvidersLoadErrorIsTheAttachmentsError() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let provider = ControlledImageProvider()

        loadImageProviders([provider], completion: h.store.beginAttachment(draftID(h)))

        try #require(provider.started)
        provider.fail(CocoaError(.fileReadUnknown))
        try await waitUntil { h.store.chat(draftID(h)).error != nil }
        #expect(h.store.chat(draftID(h)).error == CocoaError(.fileReadUnknown).localizedDescription)
        #expect(h.store.chat(draftID(h)).images.isEmpty)
    }

    @Test func leavingAListedDraftKeepsItAndLeavingAnEmptyOneEndsIt() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        try await openDraft(h, repository: false)
        let id = draftID(h)
        try await h.open(top, history: [])
        #expect(h.store.shownNewSession == nil)
        #expect(h.store.newSessions.map(\.id) == [id])
        h.store.select(row: SidebarRow(group: .workspace(workspace), item: .newSession(id)))
        #expect(h.store.shownNewSession?.id == id)
        #expect(h.store.draft(id) == "Go.")
        #expect(h.store.transcript.shown == nil)

        h.store.openNewSession(workspace: "other")
        let probe = try await h.peer.request()
        #expect(probe.method == "workspace/get")
        #expect(probe.params["workspace_id"] as? String == "other")
        #expect(h.store.newSessions.count == 2, "a listed draft stays and another starts")
        let empty = try #require(h.store.shownNewSession)
        #expect(empty.id != id)
        #expect(empty.form.workspaceID == "other")
        h.store.openNewSession(workspace: workspace)
        #expect(h.store.shownNewSession?.id == empty.id, "the shown empty draft serves")
        #expect(h.store.shownNewSession?.form.workspaceID == workspace)

        h.store.select(top)
        #expect(h.store.newSessions.map(\.id) == [id], "the empty draft ends")
        #expect(h.store.draft(id) == "Go.")
    }

    @Test func aDraftIsListedOnceItHoldsAPromptAndDiscardingEndsIt() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession(workspace: workspace)
        let id = draftID(h)
        func listed() -> [String] { h.store.sessionGroups.workspaces.first { $0.id == workspace }?.drafts ?? [] }
        #expect(listed().isEmpty)
        h.store.setDraft(id, "  \n")
        #expect(listed().isEmpty, "whitespace lists nothing")
        h.store.setDraft(id, "\n  Fix the build  \nthen test")
        #expect(listed() == [id])
        #expect(h.store.draftLabels[id] == "Fix the build")
        #expect(sidebarOrder(h.store.sessionGroups, section: .workspaces, collapsed: []).first
            == SidebarRow(group: .workspace(workspace), item: .newSession(id)), "a draft leads its workspace")
        h.store.setDraft(id, "")
        #expect(listed().isEmpty)
        h.store.attach(id, .success([png]))
        #expect(h.store.draftLabels[id] == "New Session")

        #expect(h.store.canDiscard(id))
        h.store.discard(id)
        #expect(h.store.newSessions.isEmpty)
        #expect(h.store.selection == nil)
        #expect(h.store.chats[id] == nil)
        #expect(listed().isEmpty)
    }

    @Test func aDraftBeingCreatedStaysListedAndCannotBeDiscarded() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false, text: "Go.")
        let id = draftID(h)
        h.store.create(id)
        #expect(try await h.peer.request().method == "session/create")
        #expect(h.store.draftLabels[id] == "Go.")
        #expect(!h.store.canDiscard(id))
        h.store.discard(id)
        #expect(h.store.newSessions.map(\.id) == [id])
    }

    @Test func draftsPersistAcrossLaunches() async throws {
        let folder = DraftFolder(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: folder.url) }
        let h = try Harness(drafts: folder)
        try await h.connect()
        try await openDraft(h, repository: false, text: "First")
        let first = draftID(h)
        var form = h.store.newSessions[0].form
        form.permissionMode = "auto"
        h.store.editNewSession(first, form)
        let attached = attachToDraft(h)
        h.store.openNewSession()
        _ = try await h.peer.request()
        let second = h.store.shownNewSession!.id
        h.store.setDraft(second, "Second")
        h.store.openNewSession()
        _ = try await h.peer.request()
        h.store.setDraft(h.store.shownNewSession!.id, "Discarded")
        h.store.discard(h.store.shownNewSession!.id)

        let next = try Harness(drafts: folder)
        #expect(next.store.newSessions.map(\.id) == [first, second])
        #expect(next.store.newSessions[0].form == form)
        #expect(next.store.draft(first) == "First")
        #expect(next.store.chat(first).images.map(\.id) == attached.map(\.id))
        #expect(next.store.chat(first).images.map(\.data) == [png])
        #expect(next.store.draftLabels == [first: "First", second: "Second"])

        h.store.detach(first, attached[0].id)
        h.store.setDraft(first, "")
        let images = try FileManager.default.contentsOfDirectory(atPath: folder.url.appending(path: "images").path())
        #expect(images.isEmpty, "an image no draft holds is removed")
        #expect(try Harness(drafts: folder).store.newSessions.map(\.id) == [second], "an emptied draft is not kept")
    }

    @Test func aFailedSaveIsTriedAgainOnTheNextChange() async throws {
        let folder = DraftFolder(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: folder.url) }
        // A file where the folder belongs makes the save fail.
        try Data().write(to: folder.url)
        let h = try Harness(drafts: folder)
        try await h.connect()
        h.store.openNewSession()
        let id = draftID(h)
        h.store.setDraft(id, "Go.")
        try FileManager.default.removeItem(at: folder.url)
        #expect(try Harness(drafts: folder).store.newSessions.isEmpty)
        h.store.setDraft(id, "Go.")
        #expect(try Harness(drafts: folder).store.newSessions.map(\.id) == [id], "the same text saves once it can")
    }

    @Test func aSavedDraftWithNothingLeftIsNotLoaded() async throws {
        let folder = DraftFolder(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: folder.url) }
        let h = try Harness(drafts: folder)
        try await h.connect()
        h.store.openNewSession()
        let attached = attachToDraft(h)
        try FileManager.default.removeItem(at: folder.url.appending(path: "images/\(attached[0].id)"))

        let next = try Harness(drafts: folder)
        #expect(next.store.newSessions.isEmpty, "an image-only draft whose image is gone holds nothing")
    }

    @Test func leavingAnEmptyDraftWhileAnImageLoadsEndsItAndTheImage() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession()
        let id = draftID(h)
        let finish = h.store.beginAttachment(id)
        h.store.select(top)
        #expect(h.store.newSessions.isEmpty)
        finish(.success([png]))
        #expect(h.store.newSessions.isEmpty)
        #expect(h.store.chats[id] == nil)
    }

    @Test func aSavedDraftWhoseWorkspaceIsGoneEnds() async throws {
        let folder = DraftFolder(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: folder.url) }
        let h = try Harness(drafts: folder)
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        h.store.openNewSession(workspace: "other")
        h.store.setDraft(draftID(h), "Go.")

        let next = try Harness(drafts: folder)
        #expect(next.store.newSessions.count == 1)
        try await next.connect()
        #expect(next.store.newSessions.isEmpty)
        #expect(try Harness(drafts: folder).store.newSessions.isEmpty)
    }

    @Test func firstPromptWaitsForTheImageToBeVisible() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let id = draftID(h)
        let finish = h.store.beginAttachment(id)

        #expect(h.store.chat(id).isLoadingImages)
        #expect(!h.store.canSend(id))
        h.store.send(id)
        #expect(h.store.chat(id).request == nil)
        #expect(h.store.draft(id) == "Go.")

        finish(.success([png]))
        #expect(!h.store.chat(id).isLoadingImages)
        #expect(h.store.chat(id).images.map(\.data) == [png])
        #expect(h.store.chat(id).request == nil, "loading an image does not send a prompt")
        #expect(h.store.canSend(id))

        h.store.send(id)
        let creation = try await h.peer.request()
        #expect(creation.method == "session/create")
        #expect(creation.params["images"] as? [String] == [png.base64EncodedString()])
        #expect(creation.params["session_id"] == nil)
        try await h.peer.write([reply(creation.id, ["session_id": "s1", "message_id": "p1"]), created("s1")])
        try await waitUntil { h.store.newSessions.isEmpty }
        #expect(try await h.peer.request().method == "session/get", "no session/send")
    }

    @Test func anImageStartedDuringCreationReachesTheNewSessionWithoutSendingAgain() async throws {
        let h = try Harness()
        try await h.connect()
        let (request, _) = try await creating(h)
        let finish = h.store.beginAttachment(draftID(h))
        try await h.peer.write([reply(request, ["session_id": "s1", "message_id": "p1"]), created("s1")])
        try await waitUntil { h.store.newSessions.isEmpty }
        #expect(try await h.peer.request().method == "session/get", "no session/send")

        finish(.success([png]))
        #expect(!h.store.chat("s1").isLoadingImages)
        #expect(h.store.chat("s1").images.map(\.data) == [png])
        h.store.openNewSession()
        #expect(try await h.peer.request().method == "workspace/get", "completion does not send another prompt")
    }

    @Test func creationCarriesThePromptAndOpensTheSession() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false, text: " ")
        let id = draftID(h)
        #expect(!h.store.canCreate(draftID(h)), "blank text and no images")
        h.store.attach(id, .success([gif, png]))
        h.store.detach(id, h.store.chat(id).images[0].id)
        let attached = h.store.chat(id).images
        #expect(attached.map(\.data) == [png])
        #expect(h.store.canCreate(draftID(h)), "images with blank text")
        h.store.setDraft(id, "Go.")
        h.store.create(draftID(h))
        let request = try await h.peer.request()
        #expect(h.store.creating(draftID(h)))
        #expect(h.store.chat(id).outgoing?.text == "Go.")
        #expect(h.store.chat(id).outgoing?.images == attached)
        #expect(h.store.draft(id) == "")
        #expect(h.store.chat(id).images.isEmpty)
        let localID = h.store.chat(id).outgoing!.id
        let message = "p1"
        #expect(request.params["session_id"] == nil)
        #expect(request.params["text"] as? String == "Go.")
        #expect(request.params["images"] as? [String] == [png.base64EncodedString()])
        #expect(request.params["message_id"] == nil)
        try await h.peer.write([reply(request.id, ["session_id": "s1", "message_id": message]), created("s1")])
        try await waitUntil { h.store.newSessions.isEmpty }
        #expect(h.store.chat("s1").sent?.messageID == message)
        #expect(h.store.chat("s1").acting == [localID])
        #expect(h.store.chat("s1").request == nil)
        #expect(try await h.peer.request().method == "session/get", "no session/send")
        #expect(h.store.selectedSession == "s1")
        if case .loading("s1", let previous?) = h.store.transcript {
            #expect(previous.rows.isEmpty)
        } else {
            Issue.record("the session is not loading with an empty transcript shown")
        }
        try await h.peer.write(update("s1", ["type": "prompt", "message_id": message, "text": "Go."]))
        try await waitUntil { h.store.chat("s1").outgoing == nil }
        #expect(h.store.draft("s1") == "")
    }

    @Test(arguments: [false, true])
    func creationKeepsASelectionMadeMeanwhile(lostReply: Bool) async throws {
        let h = try Harness()
        try await h.connect()
        let (id, _) = try await creating(h)
        h.store.select(top)
        #expect(try await h.peer.request().method == "session/get")
        if lostReply {
            try await h.reconnect()
            let list = try await h.peer.request()
            let catalog = try await h.peer.request()
            #expect(try await h.peer.request().method == "session/get")
            try await h.peer.write([reply(list.id, listing(adding: "s1")), reply(catalog.id, catalogFixture)])
            try await waitUntil { h.session["s1"] != nil }
            #expect(!h.store.newSessions.isEmpty)
            #expect(h.store.draft(draftID(h)) == "Go.")
            #expect(h.store.chat(draftID(h)).error == "lost connection to oxd")
        } else {
            try await h.peer.write([reply(id, ["session_id": "s1", "message_id": "p1"]), created("s1")])
            try await waitUntil { h.store.newSessions.isEmpty }
            #expect(h.store.chat("s1").outgoing?.text == "Go.")
        }
        #expect(h.store.selectedSession == top)
    }

    @Test func aRefusedCreationReturnsThePromptToTheDraft() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let id = draftID(h)
        h.store.attach(id, .success([Data("not an image".utf8)]))
        #expect(h.store.chat(id).error == AttachError.notImages.message)
        let attached = attachToDraft(h)
        #expect(h.store.chat(id).error == nil)
        h.store.create(draftID(h))
        let request = try await h.peer.request()
        try await h.peer.write(refuse(request.id, "change the model and effort in the session's settings"))
        try await waitUntil { h.store.chat(id).error != nil }
        #expect(h.store.chat(id).error == "change the model and effort in the session's settings")
        #expect(h.store.draft(id) == "Go.")
        #expect(h.store.chat(id).images == attached)
        #expect(h.store.chat(id).outgoing == nil)
        #expect(h.store.shownNewSession != nil)
        h.store.create(draftID(h))
        #expect(try await h.peer.request().method == "session/create")
        #expect(h.store.chat(id).error == nil)
    }

    @Test(arguments: ["listed", "created", "absent"])
    func aLostCreationReplyKeepsTheDraft(outcome: String) async throws {
        let h = try Harness()
        try await h.connect()
        try await creating(h)
        let id = draftID(h)
        try await h.reconnect()
        #expect(h.store.chat(id).error == "lost connection to oxd")
        #expect(h.store.draft(id) == "Go.")
        #expect(!h.store.creating(draftID(h)))
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        try await h.peer.write([
            reply(list.id, outcome == "listed" ? listing(adding: "s1") : listingFixture),
            reply(catalog.id, catalogFixture),
        ])
        if outcome == "created" { try await h.peer.write(created("s1")) }
        try await h.peer.write(event("session/labeled", ["session_id": top, "label": "Marked"]))
        try await waitUntil { h.session[top]?.label == "Marked" }
        #expect(h.store.shownNewSession != nil)
        #expect(h.store.draft(id) == "Go.")
        #expect(h.store.chat(id).error == "lost connection to oxd")
        #expect(h.store.selectedSession == nil)
    }

    @Test func aPendingProbeIsAskedAgainOnTheNextConnection() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession()
        #expect(try await h.peer.request().method == "workspace/get")
        try await h.reconnect()
        #expect([try await h.peer.request().method, try await h.peer.request().method, try await h.peer.request().method]
            == ["workspace/list", "harness/list", "workspace/get"])
    }

    @Test func aPromptDroppedAtStartupReturnsToTheNewSessionsComposer() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let attached = attachToDraft(h)
        h.store.create(draftID(h))
        let request = try await h.peer.request()
        let message = "p1"
        #expect(request.params["message_id"] == nil)
        try await h.peer.write([
            reply(request.id, ["session_id": "s1", "message_id": message]), created("s1"),
            update("s1", ["type": "prompt_cancelled", "message_id": message, "text": "Go."]),
        ])
        try await waitUntil { h.store.newSessions.isEmpty && h.store.chat("s1").outgoing == nil }
        #expect(h.store.draft("s1") == "Go.")
        #expect(h.store.chat("s1").images == attached)
    }

    @Test func removingTheDraftsWorkspaceEndsIt() async throws {
        let h = try Harness()
        try await h.connect()
        try await openDraft(h, repository: false)
        let id = draftID(h)
        _ = attachToDraft(h)
        #expect(h.store.chats[id] != nil)
        try await h.peer.write(event("workspace/removed", ["workspace_id": workspace]))
        try await waitUntil { h.store.newSessions.isEmpty }
        #expect(h.store.chats[id] == nil)
        #expect(h.store.draft(id) == "")
    }

    @Test func aListingWithoutTheDraftsWorkspaceEndsIt() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        try await openDraft(h, repository: false)
        let id = draftID(h)
        try await h.reconnect()
        let list = try await h.peer.request()
        let catalog = try await h.peer.request()
        var without = try listingFixture
        without["workspaces"] = [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]
        try await h.peer.write([reply(list.id, without), reply(catalog.id, catalogFixture)])
        try await waitUntil { h.store.listing?.order[workspace] == nil }
        #expect(h.store.newSessions.isEmpty)
        #expect(h.store.chats[id] == nil)
        #expect(h.store.draft(id) == "")
    }

    @Test func aRefusedProbeLeavesTheDraftWithoutAWorktree() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession()
        let probe = try await h.peer.request()
        h.store.setDraft(draftID(h), "Go.")
        try await h.peer.write(refuse(probe.id, "workspace not found"))
        try await waitUntil { h.store.newSessions.first?.repository == .known(false) }
        #expect(!h.store.newSessions.first!.offersWorktree)
        #expect(h.store.canCreate(draftID(h)))
    }

    // MARK: Sidebar actions

    @Test func archivingNeedsAQuietFamily() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.canArchive(top) && h.store.canArchive(pinned))
        try await h.peer.write(update("grandchild", ["type": "state", "state": "running"]))
        try await waitUntil { h.session["grandchild"]?.state == .running }
        #expect(!h.store.canArchive(top), "a grandchild runs")
        #expect(!h.store.canArchive("child"))
        #expect(h.store.canArchive(pinned))
        #expect(!h.store.canArchive("archived"), "already archived")
    }

    @Test func unarchivingNeedsAnUnarchivedParent() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.canUnarchive("archived"))
        #expect(!h.store.canUnarchive(top), "not archived")
        try await h.peer.write([
            event("session/archived", ["session_id": top]),
            event("session/archived", ["session_id": "child"]),
        ])
        try await waitUntil { h.session["child"]?.archived == true }
        #expect(h.store.canUnarchive(top))
        #expect(!h.store.canUnarchive("child"))
    }

    @Test func pinningAndDeletingFollowTheFamily() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.canPin(top) && h.store.canPin(pinned))
        #expect(!h.store.canPin("child"), "a child")
        #expect(!h.store.canDestroy(top) && !h.store.canDestroy("child"), "they have children")
        #expect(h.store.canDestroy("grandchild") && h.store.canDestroy("archived"))
    }

    @Test func renamingSendsTheTitleTypedOverTheLabel() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(h.store.canRename(top) && !h.store.canRename("child"))
        h.store.askToRename("child")
        #expect(h.store.renaming == nil, "a child")
        h.store.askToRename(top)
        #expect(h.store.renaming?.session == top)
        #expect(h.store.renaming?.title == h.session[top]?.label)
        h.store.editRenaming(" \n")
        #expect(h.store.renaming?.canRename == false)
        h.store.rename()
        #expect(h.store.renaming == nil)
        #expect(h.store.actions.isEmpty, "a blank title is not sent")
        h.store.askToRename(top)
        h.store.editRenaming("New title")
        h.store.rename()
        #expect(h.store.renaming == nil)
        let request = try await h.peer.request()
        #expect(request.method == "session/rename")
        #expect(request.params as? [String: String] == ["session_id": top, "title": "New title"])
        #expect(!h.store.canRename(top), "busy")
        try await h.peer.write(reply(request.id, [:]))
        try await waitUntil { h.store.actions.isEmpty }
        #expect(h.store.failure == nil)
    }

    @Test func aWorkspaceWithAnArchivedSessionCannotBeRemoved() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [
            ["workspace_id": "empty", "path": "/tmp/empty", "sessions": []],
            ["workspace_id": "old", "path": "/tmp/old", "sessions": [[
                "session_id": "o", "label": "o", "harness": "claude", "directory": "/tmp/old", "state": "parked",
                "archived": true, "created_at": "2026-12-01T00:00:00Z",
            ]]],
        ]))
        #expect(h.store.canRemoveWorkspace("empty"))
        #expect(!h.store.canRemoveWorkspace("old"))
        #expect(!h.store.canRemoveWorkspace(workspace))
    }

    @Test func nothingActsWhileTheLinkIsDown() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "empty", "path": "/tmp/empty", "sessions": []]]))
        h.peer.close()
        try await waitUntil { if case .down = h.store.link { true } else { false } }
        #expect(!h.store.canArchive(pinned) && !h.store.canPin(pinned) && !h.store.canDestroy("grandchild"))
        #expect(!h.store.canUnarchive("archived") && !h.store.canRemoveWorkspace("empty"))
        #expect(!h.store.canAddWorkspace)
    }

    @Test func eachActionSendsItsRequestAndSettlesByItsReply() async throws {
        let h = try Harness()
        try await h.connect()
        let actions: [(() -> Void, String, [String: String], [String: Any])] = [
            ({ h.store.archive(pinned) }, "session/archive", ["session_id": pinned], [:]),
            ({ h.store.unarchive("archived") }, "session/unarchive", ["session_id": "archived"], [:]),
            ({ h.store.unpin(pinned) }, "session/unpin", ["session_id": pinned], [:]),
            ({ h.store.pin(top) }, "session/pin", ["session_id": top], [:]),
            ({ h.store.addWorkspace(path: "/tmp/new") }, "workspace/create", ["path": "/tmp/new"],
             ["workspace_id": "new"]),
        ]
        for (act, method, params, result) in actions {
            act()
            let request = try await h.peer.request()
            #expect(request.method == method)
            #expect(request.params as? [String: String] == params)
            try await h.peer.write(reply(request.id, result))
            try await waitUntil { h.store.actions.isEmpty }
        }
        #expect(h.store.failure == nil)
    }

    @Test func aBusyTargetOffersNothingAndARefusalRaisesTheAlert() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.archive(pinned)
        let request = try await h.peer.request()
        #expect(h.store.busy(pinned))
        #expect(!h.store.canArchive(pinned) && !h.store.canPin(pinned) && !h.store.canDestroy(pinned))
        try await h.peer.write(refuse(request.id, "session is busy"))
        try await waitUntil { h.store.failure != nil }
        #expect(h.store.failure == "session is busy")
        #expect(!h.store.busy(pinned) && h.store.canArchive(pinned))
        h.store.dismissFailure()
        #expect(h.store.failure == nil)
    }

    @Test func deletingHidesTheSessionUntilOxdAnswers() async throws {
        let h = try Harness()
        try await h.connect()
        let grandchild = "grandchild"
        h.store.askToDestroy(grandchild)
        #expect(h.store.confirmation == .destroy(grandchild))
        h.store.confirm()
        let request = try await h.peer.request()
        #expect(request.method == "session/destroy")
        #expect(request.params as? [String: String] == ["session_id": grandchild])
        #expect(h.store.confirmation == nil)
        #expect(h.store.hidden == [grandchild])
        let shown = h.store.sessionGroups.workspaces.flatMap(\.sessions).flatMap { $0.flattened() }.map(\.session.id)
        #expect(!shown.contains(grandchild))
        try await h.peer.write(refuse(request.id, "worktree has uncommitted changes"))
        try await waitUntil { h.store.failure != nil }
        #expect(h.store.hidden.isEmpty)
    }

    @Test func anArchiveRefusedForUnsavedWorkAsksToDiscardIt() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.archive(pinned)
        var request = try await h.peer.request()
        try await h.peer.write(refuse(request.id, "worktree has uncommitted changes", code: -32004))
        try await waitUntil { h.store.confirmation != nil }
        #expect(h.store.confirmation == .archive(pinned, reason: "worktree has uncommitted changes"))
        #expect(h.store.failure == nil)
        // Work written during an archive leaves the family archived with its
        // folder, and the confirmation still discards it.
        try await h.peer.write(event("session/archived", ["session_id": pinned]))
        try await waitUntil { h.session[pinned]?.archived == true }
        h.store.confirm()
        request = try await h.peer.request()
        #expect(request.method == "session/archive")
        #expect(request.params as? [String: AnyHashable] == ["session_id": pinned, "discard_changes": true])
        #expect(h.store.confirmation == nil)
        try await h.peer.write(refuse(request.id, "remove worktree: failed"))
        try await waitUntil { h.store.failure != nil }
        #expect(h.store.failure == "remove worktree: failed")
        #expect(h.store.confirmation == nil)
    }

    @Test func aDeleteRefusedForUnsavedWorkRaisesTheAlert() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.askToDestroy("grandchild")
        h.store.confirm()
        let request = try await h.peer.request()
        try await h.peer.write(refuse(request.id, "worktree has uncommitted changes", code: -32004))
        try await waitUntil { h.store.failure != nil }
        #expect(h.store.failure == "worktree has uncommitted changes")
        #expect(h.store.confirmation == nil)
    }

    @Test func removingAWorkspaceHidesItUntilOxdAnswers() async throws {
        let h = try Harness()
        try await h.connect(listing(workspaces: [["workspace_id": "empty", "path": "/tmp/empty", "sessions": []]]))
        h.store.askToRemoveWorkspace("empty")
        h.store.confirm()
        let request = try await h.peer.request()
        #expect(request.method == "workspace/remove")
        #expect(request.params as? [String: String] == ["workspace_id": "empty"])
        #expect(!h.store.shownWorkspaces.contains { $0.id == "empty" })
        try await h.peer.write(refuse(request.id, "workspace has sessions"))
        try await waitUntil { h.store.failure != nil }
        #expect(h.store.shownWorkspaces.contains { $0.id == "empty" })
    }

    @Test func confirmingAnActionNoLongerAvailableSendsNothing() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.askToDestroy(pinned)
        try await h.peer.write(created("pinnedChild").replacingOccurrences(of: "\"state\"", with: "\"child\":{\"parent_id\":\"\(pinned)\"},\"state\""))
        try await waitUntil { h.session["pinnedChild"] != nil }
        h.store.confirm()
        #expect(h.store.confirmation == nil)
        h.store.archive(top)
        #expect(try await h.peer.request().method == "session/archive", "the destroy was not sent")
    }

    @Test func aLostConnectionEndsEveryActionWithTheAlert() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.archive(pinned)
        h.store.askToDestroy("grandchild")
        h.store.confirm()
        _ = try await h.peer.request()
        _ = try await h.peer.request()
        #expect(h.store.actions.count == 2)
        try await h.reconnect()
        #expect(h.store.actions.isEmpty)
        #expect(h.store.hidden.isEmpty)
        #expect(h.store.failure == "lost connection to oxd")
    }
}

