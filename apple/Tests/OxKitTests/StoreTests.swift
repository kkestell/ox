import Foundation
import Observation
import Testing
@testable import OxKit

// RecordingNotifier records the notices the store posts and withdraws; it is
// observable so a test can wait on them.
@MainActor
@Observable
private final class RecordingNotifier: Notifier {
    var posted: [Notice] = []
    var withdrawn: [String] = []

    func post(_ notice: Notice) { posted.append(notice) }
    func withdraw(approvalID: String) { withdrawn.append(approvalID) }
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

// The drop handler must request its data synchronously, even though the
// providers can deliver later. These providers finish when the test tells them.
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

// Harness runs a store whose every dial makes a socket pair; the test drives
// the other end of each as oxd.
@MainActor
private final class Harness {
    var peers: [Peer] = []
    // errorAtDial records, for each dial, the error of the link it replaces.
    var errorAtDial: [String?] = []
    var store: Store!
    let notices = RecordingNotifier()

    init() {
        store = Store(dial: { [unowned self] in
            if case .down(let error) = self.store.link { self.errorAtDial.append(error) }
            let (ours, theirs) = socketPair()
            peers.append(Peer(fd: theirs))
            return ours
        }, retryDelay: .zero, notifier: notices)
    }

    var peer: Peer { peers.last! }

    // connect starts the store and answers its workspace/list with listing.
    func connect(_ listing: [String: Any] = listingFixture) async {
        store.start()
        let request = peer.request()
        #expect(request.method == "workspace/list")
        peer.write(reply(request.id, listing))
        let catalog = peer.request()
        #expect(catalog.method == "harness/list")
        peer.write(reply(catalog.id, catalogFixture))
        await waitUntil { self.store.listing != nil && self.store.catalog != nil }
    }

    // open selects a session and answers its session/get with history.
    func open(_ session: String, history: [[String: Any]], approvals: [[String: Any]] = []) async {
        store.select(session)
        let request = peer.request()
        #expect(request.method == "session/get")
        #expect(request.params["session_id"] as? String == session)
        peer.write(reply(request.id, snapshot(history, approvals: approvals)))
        await waitUntil { self.live != nil }
    }

    // reconnect closes oxd's end and waits for the store's next connection.
    func reconnect() async {
        guard case .up(let first) = store.link else { return }
        peer.shut()
        await waitUntil { if case .up(let c) = self.store.link { c !== first } else { false } }
    }

    var live: Transcript? {
        if case .live(_, let transcript) = store.transcript { transcript } else { nil }
    }

    var session: [String: Session] { store.listing?.sessions ?? [:] }
}

// listingFixture is list.jsonl's workspace/list result.
private var listingFixture: [String: Any] { json(fixture("list.jsonl")[0])["result"] as! [String: Any] }

// catalogFixture is harness.jsonl's harness/list result.
private var catalogFixture: [String: Any] { json(fixture("harness.jsonl")[0])["result"] as! [String: Any] }

// snapshot is a session/get result with the session's settings.
private func snapshot(
    _ history: [[String: Any]] = [], queued: [[String: Any]] = [], model: String = "claude-haiku-5-5",
    approvals: [[String: Any]] = []
) -> [String: Any] {
    [
        "model": model, "effort": "low", "permission_mode": "manual", "state": "idle", "queued": queued,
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

private let workspace = "8hshwfpcuC3"
private let pinned = "C4wYpLfLEVk"
private let top = "iEc9box6muF"

private func prompt(_ text: String) -> [String: Any] { ["type": "prompt", "message_id": "m", "text": text] }
private func delta(_ text: String) -> [String: Any] { ["type": "text_delta", "message_id": "m", "text": text] }

@MainActor
@Suite(.timeLimit(.minutes(1))) struct StoreTests {
    @Test func tcpReconnectReadsFreshStateAndKeepsAnInterruptedSendAsADraft() async {
        let listener = TCPPeerListener()
        let store = Store(host: "127.0.0.1", port: listener.port, retryDelay: .zero)
        store.start()
        defer { store.suspend() }
        await waitUntil { if case .up = store.link { true } else { false } }
        guard case .up(let original) = store.link else { return }
        let peer = listener.accept()
        let initialList = peer.request()
        let initialCatalog = peer.request()
        peer.write([reply(initialList.id, listingFixture), reply(initialCatalog.id, catalogFixture)])
        await waitUntil { store.listing != nil && store.catalog != nil }
        store.select(pinned)
        let initialGet = peer.request()
        #expect(initialGet.method == "session/get")
        peer.write(reply(initialGet.id, snapshot([prompt("Before.")])))
        await waitUntil { if case .live = store.transcript { true } else { false } }
        store.setDraft(pinned, "Kept when the connection drops.")
        store.send(pinned)
        #expect(peer.request().method == "session/send")
        peer.shut()

        await waitUntil { if case .up(let current) = store.link { current !== original } else { false } }
        let nextPeer = listener.accept()
        let list = nextPeer.request()
        let catalog = nextPeer.request()
        let get = nextPeer.request()
        #expect([list.method, catalog.method, get.method] == ["workspace/list", "harness/list", "session/get"])
        nextPeer.write([
            reply(list.id, listingFixture),
            reply(catalog.id, catalogFixture),
            reply(get.id, snapshot([prompt("After.")], approvals: [approvalFields("while-away")])),
        ])
        await waitUntil { store.waiting(pinned).map(\.id) == ["while-away"] }
        guard case .live(_, let current) = store.transcript else {
            Issue.record("expected an updated transcript")
            return
        }
        #expect(current.rows.first?.kind == .input(header: nil, chunk: [.paragraph(AttributedString("After."))], first: true))
        #expect(store.draft(pinned) == "Kept when the connection drops.")
        #expect(store.chat(pinned).error == "lost connection to oxd")
    }

    @Test func suspendingAnInProgressTCPConnectionLetsTheReplacementConnect() async {
        let listener = TCPPeerListener()
        let store = Store(host: "127.0.0.1", port: listener.port, retryDelay: .zero)
        store.start()
        defer { store.suspend() }
        guard case .connecting(let first) = store.link else {
            Issue.record("expected a connection in progress")
            return
        }
        store.suspend()
        guard case .down = store.link else {
            Issue.record("expected a suspended store")
            return
        }
        store.start()
        guard case .connecting(let replacement) = store.link else {
            Issue.record("expected a replacement in progress")
            return
        }
        #expect(replacement !== first)
        await waitUntil { if case .up(let current) = store.link { current === replacement } else { false } }
    }

    @Test func updatesBeforeTheSnapshotAreInItAndAfterApply() async {
        let h = Harness()
        await h.connect()
        h.store.select(pinned)
        let request = h.peer.request()
        h.peer.write([
            update(pinned, delta("A")),
            reply(request.id, snapshot([prompt("Go."), delta("A")])),
            update(pinned, delta("B")),
        ])
        await waitUntil { h.live != nil }
        h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.live?.rows.map(\.kind) == [
            .input(header: nil, chunk: [.paragraph(AttributedString("Go."))], first: true),
            .replyTail("AB"),
        ])
    }

    @Test func stateAfterTheListingReplyApplies() async {
        let h = Harness()
        h.store.start()
        let request = h.peer.request()
        h.peer.write([
            update(top, ["type": "state", "state": "running"]),
            reply(request.id, listingFixture),
            update(pinned, ["type": "state", "state": "requires_action"]),
        ])
        await waitUntil { h.store.listing != nil }
        h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.session[pinned]?.state == .requiresAction)
        #expect(h.session[top]?.state == .idle)
    }

    @Test func replyForAnEarlierSelectionDoesNotInstall() async {
        let h = Harness()
        await h.connect()
        h.store.select(top)
        let first = h.peer.request()
        h.store.select(pinned)
        let second = h.peer.request()
        h.peer.write([
            reply(first.id, snapshot([prompt("First.")])),
            event("session/labeled", ["session_id": pinned, "label": "Marked"]),
        ])
        await waitUntil { h.session[pinned]?.label == "Marked" }
        guard case .loading(pinned, _, nil) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        h.peer.write(reply(second.id, snapshot([prompt("Second.")])))
        await waitUntil { h.live != nil }
        #expect(h.live?.rows.map(\.kind) == [
            .input(header: nil, chunk: [.paragraph(AttributedString("Second."))], first: true)
        ])
    }

    @Test func failedLoadShowsItsError() async {
        let h = Harness()
        await h.connect()
        h.store.select(top)
        let request = h.peer.request()
        h.peer.write(line(["jsonrpc": "2.0", "id": request.id, "error": ["code": -32602, "message": "unknown session"]]))
        await waitUntil { if case .failed = h.store.transcript { true } else { false } }
        guard case .failed(let id, let message) = h.store.transcript else { return }
        #expect(id == top)
        #expect(message == "unknown session")
    }

    @Test func anOxdNotListeningYetShowsNoErrorUntilADialFails() {
        var errors: [any Error] = [
            LaunchError.starting, DialError.notListening("/s"), DialError.failed("/s", "Permission denied"),
        ]
        let store = Store(dial: { throw errors.removeFirst() }, retryDelay: .seconds(3600))
        for _ in 0..<2 {
            store.start()
            guard case .down(error: nil) = store.link else {
                Issue.record("link is \(store.link)")
                return
            }
        }
        store.start()
        guard case .down(error: "could not connect to /s: Permission denied"?) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
    }

    @Test func reconnectsAndReloads() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [prompt("Before.")])
        let before = h.live!.rows
        guard case .up(let first) = h.store.link else { return }
        h.peer.shut()
        await waitUntil { if case .up(let c) = h.store.link { c !== first } else { false } }
        #expect(h.errorAtDial == [nil, "oxd closed the connection"])
        let list = h.peer.request()
        let catalog = h.peer.request()
        let get = h.peer.request()
        #expect(list.method == "workspace/list")
        #expect(catalog.method == "harness/list")
        #expect(get.method == "session/get")
        #expect(get.params["session_id"] as? String == pinned)
        guard case .loading(pinned, _, let previous?) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        #expect(previous.rows == before)
        h.peer.write([
            reply(list.id, listingFixture),
            reply(catalog.id, catalogFixture),
            reply(get.id, snapshot([prompt("Before."), delta("After.")])),
        ])
        await waitUntil { h.live?.rows.count == 2 }
    }

    @Test func destroyingTheSelectionClearsItAndArchivingKeepsIt() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [prompt("Hi.")])
        h.peer.write(event("session/archived", ["session_id": pinned]))
        await waitUntil { h.session[pinned]?.archived == true }
        #expect(h.store.selection == pinned)
        #expect(h.live != nil)
        h.peer.write(event("session/destroyed", ["session_id": pinned]))
        await waitUntil { h.session[pinned] == nil }
        #expect(h.store.selection == nil)
        guard case .none = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
    }

    @Test func eventsChangeTheListing() async {
        // The listing without the sessions the stream creates.
        var listing = listingFixture
        var workspaces = listing["workspaces"] as! [[String: Any]]
        workspaces[0]["sessions"] = (workspaces[0]["sessions"] as! [[String: Any]]).filter {
            ![pinned, "Tg1qhqfJq47"].contains($0["session_id"] as! String)
        }
        listing["workspaces"] = workspaces
        let h = Harness()
        await h.connect(listing)
        h.peer.write(fixture("stream.jsonl"))
        await waitUntil { h.session["Tg1qhqfJq47"]?.archived == true && h.session["9VQukJr6WbR"] == nil }
        #expect(h.store.listing?.order[workspace] == [top, "Pse3KU84w58", "Y18hoPbASeo", pinned, "Tg1qhqfJq47"])
        #expect(h.session[pinned]?.label == "Run ls and Format Markdown Sample")
        #expect(h.session[pinned]?.pinned == true)
        #expect(h.session[pinned]?.state == .idle)
        h.peer.write([
            update(pinned, ["type": "state", "state": "running"]),
            event("session/unpinned", ["session_id": pinned]),
            event("session/labeled", ["session_id": pinned, "label": "Relabeled"]),
        ])
        await waitUntil { h.session[pinned]?.label == "Relabeled" }
        #expect(h.session[pinned]?.state == .running)
        #expect(h.session[pinned]?.pinned == false)
        h.peer.write([
            update(pinned, ["type": "parked"]),
            event("session/unarchived", ["session_id": "Tg1qhqfJq47"]),
        ])
        await waitUntil { h.session["Tg1qhqfJq47"]?.archived == false }
        #expect(h.session[pinned]?.state == .parked)
    }

    // MARK: Chat

    // sentPrompt sends text with images attached, and returns the prompt's
    // message ID and the request's ID.
    private func sentPrompt(_ h: Harness, _ text: String = "Go.", images: [Data] = []) async -> (id: String, request: Int) {
        h.store.setDraft(pinned, text)
        if !images.isEmpty { h.store.attach(pinned, .success(images)) }
        let attached = h.store.chat(pinned).images.map { $0.data.base64EncodedString() }
        h.store.send(pinned)
        let request = h.peer.request()
        #expect(request.method == "session/send")
        #expect(request.params["session_id"] as? String == pinned)
        #expect(request.params["text"] as? String == text)
        #expect(request.params["images"] as? [String] == (attached.isEmpty ? nil : attached))
        let id = request.params["message_id"] as! String
        #expect(id == h.store.chat(pinned).outgoing?.id)
        return (id, request.id)
    }

    @Test func sendClearsTheDraftAndTheUpdateSettlesIt() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        #expect(h.store.canSend(pinned) == false)
        h.store.setDraft(pinned, "Go.")
        #expect(h.store.canSend(pinned))
        h.store.attach(pinned, .success([Data("not an image".utf8)]))
        #expect(h.store.chat(pinned).error == AttachError.notImages.message)
        #expect(h.store.chat(pinned).images.isEmpty)
        h.store.attach(pinned, .success([gif, png]))
        h.store.detach(pinned, h.store.chat(pinned).images[0].id)
        let (id, request) = await sentPrompt(h)
        #expect(h.store.draft(pinned) == "")
        #expect(h.store.chat(pinned).images.isEmpty)
        #expect(h.store.chat(pinned).error == nil)
        #expect(h.store.chat(pinned).outgoing?.text == "Go.")
        #expect(h.store.chat(pinned).outgoing?.images.map(\.data) == [png])
        #expect(!h.store.canSend(pinned))
        h.store.setDraft(pinned, "More.")
        #expect(!h.store.canSend(pinned), "one request at a time")
        h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."]),
            reply(request, [String: Any]()),
        ])
        await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.chat(pinned).outgoing?.id == id, "pending until the harness takes it")
        #expect(h.live?.queued.map(\.messageID) == [id])
        h.peer.write([
            update(pinned, ["type": "prompt", "message_id": id, "text": "Go."]),
            event("session/labeled", ["session_id": pinned, "label": "Marked"]),
        ])
        await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.store.chat(pinned).outgoing == nil)
        #expect(h.store.draft(pinned) == "More.")
    }

    @Test func refusedSendReturnsTheTextWithTheError() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        let (_, request) = await sentPrompt(h, "/model x", images: [png])
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.setDraft(pinned, "Typed since.")
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        h.peer.write(line(["jsonrpc": "2.0", "id": request, "error": ["code": -32602, "message": "use configure"]]))
        await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.draft(pinned) == "/model x\nTyped since.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == "use configure")
        #expect(h.store.chat(pinned).outgoing == nil)
    }

    @Test(arguments: [true, false])
    func cancelledPromptReturnsOnceWhicheverComesFirst(updateFirst: Bool) async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        let (id, request) = await sentPrompt(h, images: [png])
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        let cancelled = update(pinned, ["type": "prompt_cancelled", "message_id": id])
        h.peer.write(updateFirst ? [cancelled, reply(request, [String: Any]())] : [reply(request, [String: Any]()), cancelled])
        await waitUntil { h.store.chat(pinned).request == nil && h.store.chat(pinned).outgoing == nil }
        #expect(h.store.draft(pinned) == "Go.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == nil)
    }

    @Test func draftSurvivesSwitchingAndReconnecting() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        h.store.setDraft(pinned, "Unsent.")
        h.store.attach(pinned, .success([png]))
        let attached = h.store.chat(pinned).images
        h.store.select(top)
        let get = h.peer.request()
        h.peer.write(reply(get.id, snapshot()))
        await waitUntil { if case .live(top, _) = h.store.transcript { true } else { false } }
        #expect(h.store.draft(top) == "")
        #expect(h.store.chat(top).images.isEmpty)
        h.store.select(pinned)
        #expect(h.store.draft(pinned) == "Unsent.")
        #expect(h.store.chat(pinned).images == attached)
        let again = h.peer.request()
        h.peer.write(reply(again.id, snapshot()))
        await waitUntil { if case .live(pinned, _) = h.store.transcript { true } else { false } }
        await h.reconnect()
        #expect(h.store.draft(pinned) == "Unsent.")
        #expect(h.store.chat(pinned).images == attached)
    }

    @Test func configureShowsTheRequestedValueUntilOxdSaysSo() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        #expect(h.store.settings(pinned)?.model == "claude-haiku-5-5")
        #expect(h.store.canConfigure(pinned))
        h.store.configure(pinned, SettingsPatch(.model, "claude-opus-5-5"))
        let request = h.peer.request()
        #expect(request.method == "session/configure")
        #expect(request.params as? [String: String] == ["session_id": pinned, "model": "claude-opus-5-5"])
        #expect(h.store.settings(pinned)?.model == "claude-opus-5-5")
        #expect(h.live?.settings.model == "claude-haiku-5-5")
        #expect(!h.store.canConfigure(pinned))
        h.peer.write([
            event("session/configured", [
                "session_id": pinned, "model": "claude-opus-5-5", "effort": "medium", "permission_mode": "manual",
            ]),
            reply(request.id, [String: Any]()),
        ])
        await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.settings(pinned) == Settings(model: "claude-opus-5-5", effort: "medium", permissionMode: "manual"))
        h.store.configure(pinned, SettingsPatch(.effort, "high"))
        let effort = h.peer.request()
        #expect(effort.params as? [String: String] == ["session_id": pinned, "effort": "high"])
        h.peer.write(line(["jsonrpc": "2.0", "id": effort.id, "error": ["code": -32000, "message": "not accepted"]]))
        await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.settings(pinned)?.effort == "medium")
        #expect(h.store.chat(pinned).error == "not accepted")
    }

    @Test func configuredByAnotherClientChangesTheShownSettings() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "claude-sonnet-5-5", "effort": "low", "permission_mode": "auto",
        ]))
        h.peer.write(event("session/labeled", ["session_id": pinned, "label": "Marked"]))
        await waitUntil { h.session[pinned]?.label == "Marked" }
        #expect(h.store.settings(pinned) == Settings(model: "claude-sonnet-5-5", effort: "low", permissionMode: "auto"))
    }

    @Test func lostConnectionFailsASendAndReturnsItsText() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        _ = await sentPrompt(h, images: [png])
        let sent = h.store.chat(pinned).outgoing!.images
        h.store.attach(pinned, .success([png]))
        let since = h.store.chat(pinned).images
        await h.reconnect()
        #expect(h.store.draft(pinned) == "Go.")
        #expect(h.store.chat(pinned).images == sent + since)
        #expect(h.store.chat(pinned).error == "lost connection to oxd")
        #expect(h.store.chat(pinned).request == nil)
        #expect(!h.store.canSend(pinned), "the transcript is loading")
    }

    @Test(arguments: ["queued", "taken", "dropped"])
    func acceptedPromptReconcilesAtTheNextSnapshot(outcome: String) async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        let (id, request) = await sentPrompt(h)
        h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Go."]),
            reply(request, [String: Any]()),
        ])
        await waitUntil { h.store.chat(pinned).request == nil }
        #expect(h.store.chat(pinned).outgoing?.id == id)
        // oxd accepted the prompt and the harness has not taken it; a reconnect
        // asks again.
        await h.reconnect()
        _ = h.peer.request()
        _ = h.peer.request()
        let get = h.peer.request()
        let input: [String: Any] = ["message_id": id, "text": "Go."]
        switch outcome {
        case "queued": h.peer.write(reply(get.id, snapshot(queued: [input])))
        case "taken": h.peer.write(reply(get.id, snapshot([["type": "prompt"].merging(input) { a, _ in a }])))
        default: h.peer.write(reply(get.id, snapshot()))
        }
        await waitUntil { h.live != nil }
        switch outcome {
        case "queued": #expect(h.store.chat(pinned).outgoing?.id == id)
        case "taken": #expect(h.store.chat(pinned).outgoing == nil && h.store.draft(pinned) == "")
        default: #expect(h.store.chat(pinned).outgoing == nil && h.store.draft(pinned) == "Go.")
        }
    }

    @Test func stopIsOfferedWhileWorkingAndHoldsEverythingElse() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        #expect(!h.store.canStop(pinned))
        h.peer.write(update(pinned, ["type": "state", "state": "running"]))
        await waitUntil { h.session[pinned]?.state == .running }
        #expect(h.store.canStop(pinned))
        #expect(!h.store.canConfigure(pinned))
        h.store.setDraft(pinned, "Queued.")
        let (id, send) = await sentPrompt(h, "Queued.")
        h.peer.write([
            update(pinned, ["type": "prompt_queued", "message_id": id, "text": "Queued."]),
            reply(send, [String: Any]()),
        ])
        await waitUntil { h.store.chat(pinned).request == nil }
        h.store.interrupt(pinned)
        let stop = h.peer.request()
        #expect(stop.method == "session/interrupt")
        #expect(!h.store.canStop(pinned) && !h.store.canSend(pinned) && !h.store.canConfigure(pinned))
        h.peer.write([
            update(pinned, ["type": "prompt_cancelled", "message_id": id]),
            update(pinned, ["type": "state", "state": "idle"]),
            reply(stop.id, [String: Any]()),
        ])
        await waitUntil { h.store.chat(pinned).request == nil && h.session[pinned]?.state == .idle }
        #expect(h.store.draft(pinned) == "Queued.")
        #expect(h.store.canConfigure(pinned))
    }

    @Test func nothingSendsWhileTheQueueHoldsInputOrTheSessionIsArchived() async {
        let h = Harness()
        await h.connect()
        h.store.select(pinned)
        let get = h.peer.request()
        h.store.setDraft(pinned, "Go.")
        #expect(!h.store.canSend(pinned), "loading")
        h.peer.write(reply(get.id, snapshot(queued: [["message_id": "q", "text": "Held."]])))
        await waitUntil { h.live != nil }
        #expect(!h.store.canSend(pinned), "inputs wait to be taken")
        h.store.send(pinned)
        h.peer.write(update(pinned, ["type": "prompt", "message_id": "q", "text": "Held."]))
        await waitUntil { h.live?.queued.isEmpty == true }
        #expect(h.store.canSend(pinned))
        h.store.setDraft(pinned, " ")
        #expect(!h.store.canSend(pinned), "blank text and no images")
        h.store.attach(pinned, .success([png]))
        #expect(h.store.canSend(pinned), "images with blank text")
        h.peer.write(event("session/archived", ["session_id": pinned]))
        await waitUntil { h.session[pinned]?.archived == true }
        #expect(!h.store.canSend(pinned) && !h.store.canConfigure(pinned))
    }

    @Test func imagesLoadForTheSelectedSession() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [["type": "prompt", "message_id": "m", "text": "", "images": ["a", "b"]]])
        h.store.loadImage("a")
        let a = h.peer.request()
        #expect(a.method == "session/image")
        #expect(a.params as? [String: String] == ["session_id": pinned, "image_id": "a"])
        h.store.loadImage("a")
        h.store.loadImage("b")
        let b = h.peer.request()
        #expect(b.params["image_id"] as? String == "b", "a second load of a sends nothing")
        h.peer.write([
            reply(a.id, ["mime_type": "image/png", "data": png.base64EncodedString()]),
            line(["jsonrpc": "2.0", "id": b.id, "error": ["code": -32001, "message": "image not found"]]),
        ])
        await waitUntil { h.store.image("b").load != nil && h.store.image("b").load != .loading(RequestID(value: b.id)) }
        #expect(h.store.image("a").load == .loaded(png))
        #expect(h.store.image("b").load == .failed("image not found"))
        h.store.showImage("a")
        #expect(h.store.shownImage == "a")

        // A reply after the selection changed finds nothing.
        h.store.loadImage("c")
        let c = h.peer.request()
        h.store.select(top)
        #expect(h.store.image("c").load == nil && h.store.shownImage == nil)
        let get = h.peer.request()
        h.peer.write([reply(c.id, ["mime_type": "image/png", "data": png.base64EncodedString()]), reply(get.id, snapshot())])
        await waitUntil { if case .live(top, _) = h.store.transcript { true } else { false } }
        #expect(h.store.image("c").load == nil)

        // A load pending at a lost connection is sent on the next.
        h.store.loadImage("d")
        #expect(h.peer.request().params["image_id"] as? String == "d")
        await h.reconnect()
        let methods = (0..<4).map { _ in h.peer.request() }
        let again = methods.first { $0.method == "session/image" }
        #expect(again?.params as? [String: String] == ["session_id": top, "image_id": "d"])
        h.peer.write(reply(again!.id, ["mime_type": "image/png", "data": png.base64EncodedString()]))
        await waitUntil { h.store.image("d").load == .loaded(png) }
    }

    @Test func filesListAndReadForTheSelectedSession() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        h.store.refreshFiles()
        let root = h.peer.request()
        #expect(root.method == "session/list_folder")
        #expect(root.params as? [String: String] == ["session_id": pinned, "path": ""])
        h.store.refreshFiles()
        h.peer.write(reply(root.id, ["entries": [
            ["name": "b.txt", "folder": false], ["name": "src", "folder": true], ["name": "a10.txt", "folder": false],
            ["name": "a9.txt", "folder": false],
        ]]))
        await waitUntil { h.store.folders[""] != nil }
        #expect(h.store.folders[""] == .value([
            FolderEntry(name: "src", folder: true), FolderEntry(name: "a9.txt", folder: false),
            FolderEntry(name: "a10.txt", folder: false), FolderEntry(name: "b.txt", folder: false),
        ]), "a second refresh while the first is in flight sends nothing")

        h.store.setExpanded("src", true)
        let src = h.peer.request()
        #expect(src.params["path"] as? String == "src")
        h.peer.write(line(["jsonrpc": "2.0", "id": src.id, "error": ["code": -32000, "message": "permission denied"]]))
        await waitUntil { h.store.folders["src"] != nil }
        #expect(h.store.folders["src"] == .failed("permission denied"))

        // A refresh lists the directory and each expanded folder again.
        h.store.refreshFiles()
        let refreshed = [h.peer.request(), h.peer.request()]
        #expect(Set(refreshed.map { $0.params["path"] as! String }) == ["", "src"])
        h.peer.write(refreshed.map { reply($0.id, ["entries": []]) })
        await waitUntil { h.store.folders["src"] == .value([]) }

        h.store.showFile("b.txt")
        let read = h.peer.request()
        #expect(read.method == "session/read_file")
        #expect(read.params as? [String: String] == ["session_id": pinned, "path": "b.txt"])
        h.peer.write(reply(read.id, ["text": "bee\n"]))
        await waitUntil { h.store.fileText != nil }
        #expect(h.store.openFile == "b.txt" && h.store.fileText == .value("bee\n"))

        // A read for a file closed since finds nothing.
        h.store.showFile("a9.txt")
        let stale = h.peer.request()
        h.store.showFile("a10.txt")
        let current = h.peer.request()
        h.peer.write([reply(stale.id, ["text": "nine"]), reply(current.id, ["text": "ten"])])
        await waitUntil { h.store.fileText != nil }
        #expect(h.store.openFile == "a10.txt" && h.store.fileText == .value("ten"))
        h.store.closeFile()
        #expect(h.store.openFile == nil && h.store.fileText == nil)

        // A read pending at a lost connection is sent on the next.
        h.store.showFile("b.txt")
        _ = h.peer.request()
        await h.reconnect()
        let again = (0..<4).map { _ in h.peer.request() }.first { $0.method == "session/read_file" }
        #expect(again?.params["path"] as? String == "b.txt")

        // Selecting another session drops the files.
        h.store.select(top)
        #expect(h.store.folders.isEmpty && h.store.expanded.isEmpty && h.store.openFile == nil)
    }

    // A keystroke changes only the draft, so the views that read the
    // session's chat, approvals, and actions stay as they are.
    @Test func typingChangesOnlyTheDraft() async {
        let h = Harness()
        await h.connect()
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
    @Test func anImageLoadChangesOnlyItsImage() async {
        let h = Harness()
        await h.connect()
        h.store.select(pinned)
        let store: Store = h.store
        let a = changes { _ = store.image("a").load }
        let b = changes { _ = store.image("b").load }
        h.store.loadImage("b")
        #expect(!a.changed)
        #expect(b.changed)
    }

    @Test func destroyingASessionRemovesItsChat() async {
        let h = Harness()
        await h.connect()
        h.store.setDraft(pinned, "Unsent.")
        h.store.attach(pinned, .success([png]))
        #expect(h.store.chats[pinned] != nil)
        h.peer.write(event("session/destroyed", ["session_id": pinned]))
        await waitUntil { h.session[pinned] == nil }
        #expect(h.store.chats[pinned] == nil)
        #expect(h.store.draft(pinned) == "")
    }

    @Test func connectionsAskOnlyForTheListsAndTheSelectedSession() async throws {
        let h = Harness()
        h.store.start()
        h.store.select(pinned)
        try #require([h.peer.request().method, h.peer.request().method] == ["workspace/list", "harness/list"])
        #expect(h.peer.request().method == "session/get")
        await h.reconnect()
        #expect([h.peer.request().method, h.peer.request().method, h.peer.request().method]
            == ["workspace/list", "harness/list", "session/get"])
    }

    // MARK: Approvals

    private func waiting(_ h: Harness, _ session: String = pinned) -> [String] { h.store.waiting(session).map(\.id) }

    @Test func pendingApprovalsComeFromTheSnapshotAndUpdates() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        #expect(waiting(h) == ["a"])
        h.peer.write(asked(pinned, "b"))
        await waitUntil { waiting(h) == ["a", "b"] }
        h.peer.write([ended(pinned, "a"), ended(pinned, "b", "approval_cancelled")])
        await waitUntil { waiting(h).isEmpty }
    }

    @Test func toolWaitsWhileItsApprovalWaitsOnTheUser() async {
        let h = Harness()
        await h.connect()
        let use: [String: Any] = [
            "type": "tool_use", "tool_use_id": "toolu_1", "tool_name": "Bash", "input": ["command": "ls"],
        ]
        await h.open(pinned, history: [prompt("Go."), use], approvals: [approvalFields("a", toolUseID: "toolu_1")])
        func status() -> Tool.Status? {
            guard case .tool(let tool)? = h.live?.rows.last?.kind else { return nil }
            return tool.status(awaiting: h.store.awaiting(pinned))
        }
        #expect(h.store.awaiting(pinned) == ["toolu_1"])
        #expect(status() == .waiting)
        let a = h.store.waiting(pinned)[0]
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        let request = h.peer.request()
        #expect(h.store.awaiting(pinned).isEmpty)
        #expect(status() == .running, "the row leaves waiting with the card")
        h.peer.write(refuse(request.id, "approval is no longer pending"))
        await waitUntil { h.store.chat(pinned).error != nil }
        #expect(status() == .waiting, "a refused answer returns the row to waiting")
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        let retry = h.peer.request()
        h.peer.write([
            reply(retry.id, [String: Any]()), ended(pinned, "a"),
            update(pinned, ["type": "tool_result", "tool_use_id": "toolu_1", "result": ["text": "", "is_error": false]]),
        ])
        await waitUntil { status() == .done }
        #expect(h.store.awaiting(pinned).isEmpty)
    }

    private func approval(_ id: String = "a") -> Approval { Approval(id: id, tool: "Bash", input: ["command": .string("ls")]) }

    @Test func submitSendsTheAnswerAndHidesTheApprovalWhileInFlight() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        h.store.answer(pinned, a, .allow(updatedInput: .object(a.input)))
        let request = h.peer.request()
        #expect(request.method == "session/approve")
        #expect(request.params["session_id"] as? String == pinned)
        #expect(request.params["request_id"] as? String == "a")
        let response = request.params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "allow")
        #expect((response["updatedInput"] as! [String: Any])["command"] as? String == "ls")
        #expect(waiting(h).isEmpty)
        #expect(!h.store.canAnswer(pinned, a), "one answer in flight per approval")
        h.store.answer(pinned, a, .deny(message: "No."))
        h.peer.write(reply(request.id, [String: Any]()))
        h.peer.write(ended(pinned, "a"))
        await waitUntil { h.store.chat(pinned).answering.isEmpty && h.live?.approvals.isEmpty == true }
        #expect(waiting(h).isEmpty)
        #expect(h.store.chat(pinned).error == nil)
    }

    @Test func aReplyBeforeOrAfterTheAnsweredUpdateSettlesTheSame() async {
        for replyFirst in [true, false] {
            let h = Harness()
            await h.connect()
            await h.open(pinned, history: [], approvals: [approvalFields("a")])
            h.store.answer(pinned, h.store.waiting(pinned)[0], .deny(message: "No."))
            let request = h.peer.request()
            let lines = [reply(request.id, [String: Any]()), ended(pinned, "a")]
            h.peer.write(replyFirst ? lines : lines.reversed())
            await waitUntil { h.live?.approvals.isEmpty == true && h.store.chat(pinned).answering.isEmpty }
            #expect(waiting(h).isEmpty)
            #expect(h.store.chat(pinned).drafts.isEmpty)
        }
    }

    @Test func aRefusedAnswerReturnsTheApprovalWithItsDraftAndTheError() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Use rg.")
        h.store.setDraft(pinned, a, draft)
        h.store.answer(pinned, a, draft.denial)
        let request = h.peer.request()
        h.peer.write(line(["jsonrpc": "2.0", "id": request.id, "error": ["code": -32003, "message": "approval is no longer pending"]]))
        await waitUntil { h.store.chat(pinned).error != nil }
        #expect(h.store.chat(pinned).error == "approval is no longer pending")
        #expect(waiting(h) == ["a"])
        #expect(h.store.draft(pinned, a) == draft)
    }

    @Test func draftsSurviveSelectingAwayAndBack() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Not yet.")
        h.store.setDraft(pinned, a, draft)
        await h.open(top, history: [])
        #expect(h.store.waiting(pinned).isEmpty)
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        #expect(h.store.draft(pinned, a) == draft)
    }

    @Test func answeredElsewhereRemovesTheApprovalAndItsDraft() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Wait.")
        h.store.setDraft(pinned, a, draft)
        h.peer.write(ended(pinned, "a"))
        await waitUntil { waiting(h).isEmpty }
        #expect(h.store.chat(pinned).drafts.isEmpty)
        h.store.answer(pinned, a, .deny(message: "Late."))
        #expect(h.store.chat(pinned).answering.isEmpty, "a gone approval is not answered")
    }

    @Test func endForAnUnloadedSessionRemovesItsDraft() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.waiting(pinned)[0]
        h.store.setDraft(pinned, a, ApprovalDraft())
        await h.open(top, history: [])
        h.peer.write(ended(pinned, "a"))
        h.peer.write(event("session/labeled", ["session_id": top, "label": "Marked"]))
        await waitUntil { h.session[top]?.label == "Marked" }
        #expect(h.store.chat(pinned).drafts.isEmpty)
    }

    @Test func aLostConnectionReturnsAnswersInFlightAndReloadReconciles() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        let a = h.store.waiting(pinned)[0]
        let b = h.store.waiting(pinned)[1]
        h.store.setDraft(pinned, a, ApprovalDraft())
        h.store.setDraft(pinned, b, ApprovalDraft())
        h.store.answer(pinned, a, .deny(message: "No."))
        h.store.answer(pinned, b, .deny(message: "No."))
        #expect(h.peer.request().method == "session/approve")
        #expect(h.peer.request().method == "session/approve")
        #expect(waiting(h).isEmpty)
        await h.reconnect()
        #expect(h.store.chat(pinned).answering.isEmpty)
        let list = h.peer.request()
        let catalog = h.peer.request()
        let get = h.peer.request()
        h.peer.write([
            reply(list.id, listingFixture), reply(catalog.id, catalogFixture),
            reply(get.id, snapshot(approvals: [approvalFields("b")])),
        ])
        await waitUntil { h.live?.approvals.map(\.id) == ["b"] }
        #expect(waiting(h) == ["b"], "a stays gone and b is still pending")
        #expect(h.store.chat(pinned).drafts.keys.sorted() == ["b"])
    }

    @Test(arguments: [false, true])
    func suspendingSettlesAnApprovalAnswerBeforeReconnect(accepted: Bool) async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let approval = h.store.waiting(pinned)[0]
        let draft = ApprovalDraft(reply: "Use rg.")
        h.store.setDraft(pinned, approval, draft)
        h.store.answer(pinned, approval, .deny(message: "Use rg."))
        let answer = h.peer.request()
        #expect(answer.method == "session/approve")
        if accepted {
            h.peer.write(reply(answer.id, [String: Any]()))
            await waitUntil { h.store.chat(pinned).answering[approval.id] == .accepted }
        }

        h.store.suspend()
        #expect(h.store.chat(pinned).answering.isEmpty)
        #expect(h.store.chat(pinned).error == (accepted ? nil : "lost connection to oxd"))
        h.store.start()
        let list = h.peer.request()
        let catalog = h.peer.request()
        let get = h.peer.request()
        #expect([list.method, catalog.method, get.method] == ["workspace/list", "harness/list", "session/get"])
        h.peer.write([
            reply(list.id, listingFixture), reply(catalog.id, catalogFixture),
            reply(get.id, snapshot(approvals: accepted ? [] : [approvalFields("a")])),
        ])
        await waitUntil { h.live != nil }
        #expect(waiting(h) == (accepted ? [] : ["a"]))
        #expect(h.store.chat(pinned).drafts[approval.id] == (accepted ? nil : draft))
        #expect(h.store.chat(pinned).error == (accepted ? nil : "lost connection to oxd"))
        h.store.openNewSession()
        #expect(h.peer.request().method == "workspace/get", "reconnect does not resend the approval")
    }

    @Test func twoApprovalsAreAnsweredIndependently() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        let all = h.store.waiting(pinned)
        h.store.answer(pinned, all[0], .deny(message: "One."))
        h.store.answer(pinned, all[1], .deny(message: "Two."))
        let first = h.peer.request()
        let second = h.peer.request()
        #expect([first, second].map { $0.params["request_id"] as? String } == ["a", "b"])
        h.peer.write(line(["jsonrpc": "2.0", "id": first.id, "error": ["code": -32003, "message": "gone"]]))
        h.peer.write([reply(second.id, [String: Any]()), ended(pinned, "b")])
        await waitUntil { h.live?.approvals.map(\.id) == ["a"] }
        #expect(waiting(h) == ["a"])
    }

    @Test func approvalsNotifyWhenTheUserIsElsewhere() async {
        let h = Harness()
        await h.connect()
        h.store.frontmost = true
        h.peer.write(asked(top, "a", "Bash", ["command": "rm -rf x"]))
        await waitUntil { !h.notices.posted.isEmpty }
        let label = h.session[top]!.label
        #expect(h.notices.posted == [Notice(sessionID: top, approvalID: "a", title: label, body: "Allow Bash? rm -rf x")])
        h.store.frontmost = false
        await h.open(pinned, history: [])
        h.peer.write(asked(pinned, "b"))
        await waitUntil { h.notices.posted.count == 2 }
        #expect(h.notices.posted[1].approvalID == "b", "not frontmost: the selected session notifies too")
    }

    @Test func approvalsDoNotNotifyForWhatTheUserSees() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("pending")])
        h.store.frontmost = true
        h.peer.write([
            asked(pinned, "seen"),
            asked(top, "dup"),
            asked(top, "dup"),
            event("session/archived", ["session_id": "Pse3KU84w58"]),
            asked("Pse3KU84w58", "archived"),
            asked("unknown", "stranger"),
            asked(top, "last"),
        ])
        await waitUntil { h.notices.posted.count == 2 }
        #expect(h.notices.posted.map(\.approvalID) == ["dup", "last"])
    }

    @Test func notificationsWithdrawWhenTheApprovalEnds() async {
        let h = Harness()
        await h.connect()
        h.peer.write([asked(top, "a"), asked(top, "b")])
        await waitUntil { h.notices.posted.count == 2 }
        h.peer.write([ended(top, "a"), ended(top, "b", "approval_cancelled"), ended(top, "never")])
        await waitUntil { h.notices.withdrawn.count == 2 }
        #expect(h.notices.withdrawn == ["a", "b"])
    }

    @Test func destroyingASessionWithdrawsItsNotifications() async {
        let h = Harness()
        await h.connect()
        h.peer.write([asked(top, "a"), asked(pinned, "b")])
        await waitUntil { h.notices.posted.count == 2 }
        h.peer.write(event("session/destroyed", ["session_id": top]))
        await waitUntil { !h.notices.withdrawn.isEmpty }
        #expect(h.notices.withdrawn == ["a"])
    }

    // MARK: menu rules

    @Test func settingMenusOfferTheCatalogAndTheCurrentValue() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.settingMenus(pinned).isEmpty)
        await h.open(pinned, history: [])
        var menus = h.store.settingMenus(pinned)
        #expect(menus.map(\.title) == ["Model", "Effort", "Permission Mode"])
        #expect(menus.map(\.current) == ["claude-haiku-5-5", "low", "manual"])
        #expect(menus[0].choices.map(\.id) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])
        #expect(menus[2].choices.map(\.id) == ["manual", "auto"])
        #expect(menus.allSatisfy(\.enabled) && menus.allSatisfy { !$0.pending })
        #expect(menus.map(\.field) == [.model, .effort, .permissionMode])
        h.peer.write(event("session/configured", [
            "session_id": pinned, "model": "retired", "effort": "low", "permission_mode": "manual",
        ]))
        await waitUntil { h.store.settings(pinned)?.model == "retired" }
        menus = h.store.settingMenus(pinned)
        #expect(menus[0].choices.last == Option(id: "retired", name: "retired"))
        #expect(!menus[1].enabled, "an unknown model offers no efforts")
    }

    @Test func settingMenusHoldWhileARequestIsInFlightAndNamePendingField() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        h.store.configure(pinned, SettingsPatch(.permissionMode, "auto"))
        _ = h.peer.request()
        let menus = h.store.settingMenus(pinned)
        #expect(menus.allSatisfy { !$0.enabled })
        #expect(menus.map(\.pending) == [false, false, true])
        #expect(menus[2].current == "auto")
    }

    @Test func settingMenusHoldWhileATurnRuns() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [])
        h.peer.write(update(pinned, ["type": "state", "state": "running"]))
        await waitUntil { h.store.isWorking(pinned) }
        #expect(h.store.settingMenus(pinned).allSatisfy { !$0.enabled })
    }

    @Test func frontIsTheFirstWaitingApproval() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.front(pinned) == nil)
        await h.open(pinned, history: [], approvals: [approvalFields("a"), approvalFields("b")])
        #expect(h.store.front(pinned)?.id == "a")
        let a = h.store.front(pinned)!
        h.store.deny(pinned, a)
        _ = h.peer.request()
        #expect(h.store.front(pinned)?.id == "b")
    }

    @Test func allowAndDenyFollowTheCardsDraft() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.front(pinned)!
        #expect(h.store.canAllow(pinned, a) && h.store.canAnswer(pinned, a))
        h.store.setDraft(pinned, a, ApprovalDraft(reply: "Use rg."))
        #expect(!h.store.canAllow(pinned, a), "a typed reply only denies")
        h.store.allow(pinned, a)
        h.store.deny(pinned, a)
        let request = h.peer.request()
        let response = request.params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "deny")
        #expect(response["message"] as? String == "Use rg.")
        #expect(!h.store.canAnswer(pinned, a), "one answer in flight")
        h.store.allow(pinned, a)
    }

    @Test func allowSendsTheCallsInput() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        h.store.allow(pinned, h.store.front(pinned)!)
        let response = h.peer.request().params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "allow")
    }

    @Test func denyDeclinesAFormAndAllowIsUnavailable() async {
        let h = Harness()
        await h.connect()
        let input: [String: Any] = [
            "questions": [["question": "Which?", "header": "H", "options": [["label": "A", "description": "a"]], "multiSelect": false]],
        ]
        await h.open(pinned, history: [], approvals: [approvalFields("q", "AskUserQuestion", input)])
        let form = h.store.front(pinned)!
        #expect(form.questions != nil)
        #expect(!h.store.canAllow(pinned, form))
        h.store.deny(pinned, form)
        let response = h.peer.request().params["response"] as! [String: Any]
        #expect(response["behavior"] as? String == "deny")
        #expect(response["message"] as? String == "User declined to answer")
    }

    @Test func nothingAnswersWhileTheLinkIsDown() async {
        let h = Harness()
        await h.connect()
        await h.open(pinned, history: [], approvals: [approvalFields("a")])
        let a = h.store.front(pinned)!
        h.peer.close()
        await waitUntil { if case .down = h.store.link { true } else { false } }
        #expect(!h.store.canAllow(pinned, a) && !h.store.canAnswer(pinned, a))
    }

    @Test func nextAndPreviousSessionStopAtTheEndsAndSkipCollapsedChildren() async {
        let h = Harness()
        await h.connect()
        let order = sidebarOrder(h.store.listing!, collapsed: [], showArchived: [], hidden: [])
        #expect(order.first == pinned && order.count > 2)
        #expect(h.store.canSelectNext && h.store.canSelectPrevious)
        h.store.selectNext()
        #expect(h.store.selection == pinned, "no selection starts at the top")
        #expect(!h.store.canSelectPrevious)
        _ = h.peer.request()
        h.store.selectNext()
        #expect(h.store.selection == order[1])
        h.store.toggleCollapsed(top)
        h.store.selectNext()
        #expect(h.store.selection == order[1], "the collapsed group's children are skipped")
        h.store.selectPrevious()
        #expect(h.store.selection == pinned)
        h.store.toggleCollapsed(top)
        h.store.select(order.last)
        #expect(!h.store.canSelectNext)
        h.store.selectNext()
        #expect(h.store.selection == order.last)
    }

    @Test func aSelectionHiddenByACollapseMovesToTheEnds() async {
        let h = Harness()
        await h.connect()
        let order = sidebarOrder(h.store.listing!, collapsed: [], showArchived: [], hidden: [])
        h.store.select(order.last)
        h.store.toggleCollapsed(top)
        #expect(!sidebarOrder(h.store.listing!, collapsed: h.store.collapsed, showArchived: [], hidden: []).contains(order.last!))
        h.store.selectNext()
        #expect(h.store.selection == pinned)
        h.store.select(order.last)
        h.store.selectPrevious()
        #expect(h.store.selection == sidebarOrder(h.store.listing!, collapsed: h.store.collapsed, showArchived: [], hidden: []).last)
    }

    // MARK: Skills

    @Test func typingASlashInAClaudeSessionOffersSkillsAndChoosingOneFillsTheDraft() async {
        let h = Harness()
        await h.connect()
        let skills: [String: Any] = ["skills": [["name": "echo", "description": "Echo."], ["name": "review"]]]
        h.store.setDraft(top, "/")
        let first = h.peer.request()
        #expect(first.method == "skill/list")
        h.peer.write(reply(first.id, skills))
        await waitUntil { h.store.skills.count == 2 }
        #expect(h.store.offeredSkills(top).map(\.name) == ["echo", "review"])

        h.store.setDraft(top, "/ec")
        #expect(h.store.offeredSkills(top).map(\.name) == ["echo"])
        h.store.chooseSkill(top, h.store.offeredSkills(top)[0])
        #expect(h.store.draft(top) == "/ox:echo ")
        #expect(h.store.offeredSkills(top).isEmpty)

        // Narrowing and choosing asked nothing: the next request is the
        // new-session draft's probe.
        h.store.openNewSession()
        let probe = h.peer.request()
        #expect(probe.method == "workspace/get")
        h.peer.write(reply(probe.id, ["repository": false]))

        h.store.setDraft(top, "")
        h.store.setDraft(top, "/")
        let second = h.peer.request()
        #expect(second.method == "skill/list")
        h.peer.write(reply(second.id, skills))
        await waitUntil { h.store.newSession?.repository == .known(false) }

        h.peer.write(event("session/created", [
            "workspace_id": workspace, "session_id": "ur-session", "label": "Ur", "harness": "ur",
            "directory": "/tmp/oxfixture", "state": "parked",
        ]))
        await waitUntil { h.session["ur-session"] != nil }
        h.store.setDraft("ur-session", "/")
        #expect(h.store.offeredSkills("ur-session").isEmpty)

        #expect(h.store.newSession?.form.harness == "claude")
        h.store.setDraft(draftID(h), "/")
        #expect(h.store.offeredSkills(draftID(h)).map(\.name) == ["echo", "review"])
    }

    // MARK: iPhone listener

    @Test func loadIPhoneAsksOnceAtATimeAndShowsTheReply() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.iphone == nil)
        h.store.loadIPhone()
        h.store.loadIPhone()
        let first = h.peer.request()
        #expect(first.method == "iphone/addresses")
        h.peer.write(reply(first.id, ["port": 8765, "addresses": ["100.101.102.103"]]))
        await waitUntil { h.store.iphone != nil }
        #expect(h.store.iphone == .value(IPhoneListener(port: 8765, addresses: ["100.101.102.103"])))

        // The second call sent nothing, so the next request follows the first.
        h.store.loadIPhone()
        let second = h.peer.request()
        #expect(second.method == "iphone/addresses")
        #expect(second.id == first.id + 1)
        h.peer.write(line(["jsonrpc": "2.0", "id": second.id, "error": ["code": -32601, "message": "Method not found"]]))
        await waitUntil { h.store.iphone == .failed("Method not found") }
    }

    @Test func loadIPhoneAsksAgainAfterAReconnect() async {
        let h = Harness()
        await h.connect()
        h.store.loadIPhone()
        #expect(h.peer.request().method == "iphone/addresses")
        await h.reconnect()
        #expect(h.peer.request().method == "workspace/list")
        #expect(h.peer.request().method == "harness/list")
        h.store.loadIPhone()
        let request = h.peer.request()
        #expect(request.method == "iphone/addresses")
        h.peer.write(reply(request.id, ["addresses": [String]()]))
        await waitUntil { h.store.iphone == .value(IPhoneListener(port: nil, addresses: [])) }
    }

    // MARK: New session

    // draftID is the new-session draft's session ID.
    private func draftID(_ h: Harness) -> String { h.store.newSession!.sessionID }

    // openDraft starts the new-session draft, answers its workspace/get with
    // repository, and types text.
    private func openDraft(_ h: Harness, repository: Bool, text: String = "Go.") async {
        h.store.openNewSession()
        let probe = h.peer.request()
        #expect(probe.method == "workspace/get")
        #expect(probe.params["workspace_id"] as? String == workspace)
        h.peer.write(reply(probe.id, ["repository": repository]))
        await waitUntil { h.store.newSession?.repository == .known(repository) }
        h.store.setDraft(draftID(h), text)
    }

    // attachToDraft attaches a PNG to the draft's prompt and returns the
    // draft's images.
    private func attachToDraft(_ h: Harness) -> [OxKit.Attachment] {
        h.store.attach(draftID(h), .success([png]))
        return h.store.chat(draftID(h)).images
    }

    private func refuse(_ id: Int, _ message: String) -> String {
        line(["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": message]])
    }

    private func created(_ session: String, in workspaceID: String = workspace) -> String {
        event("session/created", [
            "workspace_id": workspaceID, "session_id": session, "label": session, "harness": "claude",
            "directory": "/tmp/oxfixture", "state": "parked",
        ])
    }

    // creating starts the draft, creates, and returns the session/create
    // request.
    private func creating(_ h: Harness, repository: Bool = false) async -> (id: Int, params: [String: Any]) {
        await openDraft(h, repository: repository)
        h.store.create()
        let request = h.peer.request()
        #expect(request.method == "session/create")
        return (request.id, request.params)
    }

    // listing is the fixture's listing, with a session in its workspace and
    // more workspaces.
    private func listing(adding session: String? = nil, workspaces more: [[String: Any]] = []) -> [String: Any] {
        var listing = listingFixture
        var workspaces = listing["workspaces"] as! [[String: Any]]
        if let session {
            workspaces[0]["sessions"] = (workspaces[0]["sessions"] as! [[String: Any]]) + [[
                "session_id": session, "label": session, "harness": "claude", "directory": "/tmp/oxfixture",
                "state": "parked",
            ]]
        }
        listing["workspaces"] = workspaces + more
        return listing
    }

    @Test func outsideARepositoryNoWorktreeIsOfferedOrSent() async {
        let h = Harness()
        await h.connect()
        h.store.openNewSession()
        #expect(h.store.shownNewSession != nil)
        #expect(h.store.shownNewSession == h.store.newSession)
        let probe = h.peer.request()
        let id = draftID(h)
        h.store.setDraft(id, "Go.")
        #expect(!h.store.canCreate, "the probe has not answered")
        #expect(!h.store.canSend(id))
        h.peer.write(reply(probe.id, ["repository": false]))
        await waitUntil { h.store.newSession?.repository == .known(false) }
        #expect(!h.store.newSession!.offersWorktree)
        h.store.setDraft(id, " \n")
        #expect(!h.store.canCreate, "blank text")
        #expect(!h.store.canSend(id))
        h.store.setDraft(id, "Go.")
        #expect(h.store.canCreate)
        #expect(h.store.canSend(id))
        h.store.send(id)
        let request = h.peer.request()
        #expect(request.method == "session/create")
        #expect(request.params as? [String: String] == [
            "session_id": id, "workspace_id": workspace, "harness": "claude", "model": "claude-haiku-5-5",
            "effort": "low", "permission_mode": "manual",
        ])
        #expect(!h.store.canCreate, "one creation at a time")
        #expect(!h.store.canSend(id))
    }

    @Test func inARepositoryTheWorktreeChoiceIsSent() async {
        let h = Harness()
        await h.connect()
        let (_, params) = await creating(h, repository: true)
        #expect(h.store.newSession!.offersWorktree)
        #expect(params["worktree"] as? Bool == true)
    }

    @Test func changingTheWorkspaceAsksAgainWithANewID() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        h.store.openNewSession()
        let first = h.peer.request()
        let firstID = h.store.newSession!.sessionID
        var form = h.store.newSession!.form
        form.workspaceID = "other"
        h.store.editNewSession(form)
        let second = h.peer.request()
        #expect(second.method == "workspace/get")
        #expect(second.params["workspace_id"] as? String == "other")
        #expect(h.store.newSession!.sessionID != firstID)
        h.peer.write([reply(first.id, ["repository": true]), reply(second.id, ["repository": false])])
        await waitUntil { if case .known = h.store.newSession!.repository { true } else { false } }
        #expect(h.store.newSession!.repository == .known(false), "the first workspace's answer is ignored")
    }

    @Test func anAttachmentInFlightFollowsTheDraftToItsNewWorkspace() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        await openDraft(h, repository: false)
        let initial = draftID(h)
        let finish = h.store.beginAttachment(initial)
        h.store.openNewSession(workspace: "other")
        #expect(h.peer.request().params["workspace_id"] as? String == "other")
        let moved = draftID(h)
        #expect(moved != initial)
        finish(.success([png]))

        #expect(h.store.chat(moved).images.map(\.data) == [png])
        #expect(h.store.chats[initial] == nil)
    }

    @Test func aDiscardedDraftsAttachmentDoesNotReachItsReplacement() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        await openDraft(h, repository: false)
        let discarded = draftID(h)
        let finish = h.store.beginAttachment(discarded)
        h.peer.write(event("workspace/removed", ["workspace_id": workspace]))
        await waitUntil { h.store.newSession == nil }
        h.store.openNewSession(workspace: "other")
        #expect(h.peer.request().params["workspace_id"] as? String == "other")
        let replacement = draftID(h)
        finish(.success([png]))

        #expect(h.store.chat(replacement).images.isEmpty)
        #expect(h.store.chats[discarded] == nil)
    }

    @Test func allProviderLoadsStartBeforeTheDropReturnsAndAttachInOrder() async throws {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let first = ControlledImageProvider()
        let second = ControlledImageProvider()

        loadImageProviders([first, second], completion: h.store.beginAttachment(draftID(h)))

        try #require(first.started && second.started)
        second.finish(gif)
        first.finish(png)
        await waitUntil { h.store.chat(draftID(h)).images.count == 2 }
        #expect(h.store.chat(draftID(h)).images.map(\.data) == [png, gif])
    }

    @Test func aProvidersLoadErrorIsTheAttachmentsError() async throws {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let provider = ControlledImageProvider()

        loadImageProviders([provider], completion: h.store.beginAttachment(draftID(h)))

        try #require(provider.started)
        provider.fail(CocoaError(.fileReadUnknown))
        await waitUntil { h.store.chat(draftID(h)).error != nil }
        #expect(h.store.chat(draftID(h)).error == CocoaError(.fileReadUnknown).localizedDescription)
        #expect(h.store.chat(draftID(h)).images.isEmpty)
    }

    @Test func leavingTheDraftKeepsIt() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        await openDraft(h, repository: false)
        let id = draftID(h)
        await h.open(top, history: [])
        #expect(h.store.shownNewSession == nil)
        #expect(h.store.newSession?.sessionID == id)
        h.store.openNewSession()
        #expect(h.store.selection == nil)
        #expect(h.store.shownNewSession?.sessionID == id)
        #expect(h.store.draft(id) == "Go.")
        h.store.openNewSession(workspace: "other")
        // The next request is the moved draft's; reopening the kept one asked
        // nothing.
        let probe = h.peer.request()
        #expect(probe.method == "workspace/get")
        #expect(probe.params["workspace_id"] as? String == "other")
        let moved = draftID(h)
        #expect(moved != id)
        #expect(h.store.newSession?.form.workspaceID == "other")
        #expect(h.store.draft(moved) == "Go.")
        #expect(h.store.chats[id] == nil)
    }

    @Test func firstPromptWaitsForTheImageToBeVisible() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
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
        let creation = h.peer.request()
        #expect(creation.method == "session/create")
        h.peer.write([created(id), reply(creation.id, ["session_id": id])])
        await waitUntil { h.store.newSession == nil }
        let send = h.peer.request()
        #expect(send.method == "session/send")
        #expect(send.params["images"] as? [String] == [png.base64EncodedString()])
    }

    @Test func anImageStartedDuringCreationReachesTheNewSessionWithoutSendingAgain() async {
        let h = Harness()
        await h.connect()
        let (request, params) = await creating(h)
        let id = params["session_id"] as! String
        let finish = h.store.beginAttachment(id)
        h.peer.write([created(id), reply(request, ["session_id": id])])
        await waitUntil { h.store.newSession == nil }
        let sent = h.peer.request()
        #expect(sent.method == "session/send")
        #expect(sent.params["images"] == nil)
        #expect(h.peer.request().method == "session/get")

        finish(.success([png]))
        #expect(!h.store.chat(id).isLoadingImages)
        #expect(h.store.chat(id).images.map(\.data) == [png])
        h.store.openNewSession()
        #expect(h.peer.request().method == "workspace/get", "completion does not send another prompt")
    }

    @Test func creationSendsThePromptAndOpensTheSession() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false, text: " ")
        let id = draftID(h)
        #expect(!h.store.canCreate, "blank text and no images")
        h.store.attach(id, .success([gif, png]))
        h.store.detach(id, h.store.chat(id).images[0].id)
        let attached = h.store.chat(id).images
        #expect(attached.map(\.data) == [png])
        #expect(h.store.canCreate, "images with blank text")
        h.store.setDraft(id, "Go.")
        h.store.create()
        let request = h.peer.request()
        #expect(request.params["session_id"] as? String == id)
        #expect(h.store.creatingNewSession)
        #expect(h.store.chat(id).outgoing?.text == "Go.")
        #expect(h.store.chat(id).outgoing?.images == attached)
        #expect(h.store.draft(id) == "")
        #expect(h.store.chat(id).images.isEmpty)
        let message = h.store.chat(id).outgoing!.id
        h.peer.write([created(id), reply(request.id, ["session_id": id])])
        await waitUntil { h.store.newSession == nil }
        let send = h.peer.request()
        #expect(send.method == "session/send")
        #expect(send.params["session_id"] as? String == id)
        #expect(send.params["text"] as? String == "Go.")
        #expect(send.params["images"] as? [String] == [png.base64EncodedString()])
        #expect(send.params["message_id"] as? String == message)
        #expect(h.store.chat(id).outgoing?.id == message)
        #expect(h.peer.request().method == "session/get")
        #expect(h.store.selection == id)
        if case .loading(id, _, let previous?) = h.store.transcript {
            #expect(previous.rows.isEmpty)
        } else {
            Issue.record("the session is not loading with an empty transcript shown")
        }
    }

    @Test(arguments: [false, true])
    func creationKeepsASelectionMadeMeanwhile(lostReply: Bool) async {
        let h = Harness()
        await h.connect()
        let (id, params) = await creating(h)
        let session = params["session_id"] as! String
        h.store.select(top)
        #expect(h.peer.request().method == "session/get")
        if lostReply {
            await h.reconnect()
            let list = h.peer.request()
            let catalog = h.peer.request()
            #expect(h.peer.request().method == "session/get")
            h.peer.write([reply(list.id, listing(adding: session)), reply(catalog.id, catalogFixture)])
            await waitUntil { h.store.newSession == nil }
            #expect(h.store.draft(session) == "Go.")
            #expect(h.store.chat(session).error == "check this session's settings, then send")
        } else {
            h.peer.write([created(session), reply(id, ["session_id": session])])
            await waitUntil { h.store.newSession == nil }
            #expect(h.peer.request().method == "session/send")
        }
        #expect(h.store.selection == top)
    }

    @Test func aRefusedCreationReturnsThePromptToTheDraft() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let id = draftID(h)
        h.store.attach(id, .success([Data("not an image".utf8)]))
        #expect(h.store.chat(id).error == AttachError.notImages.message)
        let attached = attachToDraft(h)
        #expect(h.store.chat(id).error == nil)
        h.store.create()
        let request = h.peer.request()
        #expect(request.params["session_id"] as? String == id)
        h.peer.write(refuse(request.id, "model is not offered"))
        await waitUntil { h.store.chat(id).error != nil }
        #expect(h.store.chat(id).error == "model is not offered")
        #expect(h.store.draft(id) == "Go.")
        #expect(h.store.chat(id).images == attached)
        #expect(h.store.chat(id).outgoing == nil)
        #expect(h.store.shownNewSession?.sessionID == id)
        h.store.create()
        let retry = h.peer.request()
        #expect(retry.params["session_id"] as? String == id)
        #expect(h.store.chat(id).error == nil)
    }

    @Test func anExistingSessionOpensWithThePromptUnsent() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let attached = attachToDraft(h)
        h.store.create()
        let request = h.peer.request()
        let session = request.params["session_id"] as! String
        h.peer.write(reply(request.id, ["session_id": session, "existing": true]))
        await waitUntil { h.store.newSession == nil }
        #expect(h.peer.request().method == "session/get", "no session/send")
        #expect(h.store.newSession == nil)
        #expect(h.store.selection == session)
        #expect(h.store.draft(session) == "Go.")
        #expect(h.store.chat(session).images == attached)
        #expect(h.store.chat(session).error == "check this session's settings, then send")
        #expect(h.store.chat(session).request == nil)
    }

    @Test(arguments: ["listed", "created", "absent"])
    func aLostCreationReplyRecoversOnceOxdShowsTheSession(outcome: String) async {
        let h = Harness()
        await h.connect()
        let (_, params) = await creating(h)
        let session = params["session_id"] as! String
        await h.reconnect()
        #expect(h.store.chat(session).error == "lost connection to oxd")
        #expect(h.store.draft(session) == "Go.")
        #expect(!h.store.creatingNewSession)
        let list = h.peer.request()
        let catalog = h.peer.request()
        h.peer.write([
            reply(list.id, outcome == "listed" ? listing(adding: session) : listingFixture),
            reply(catalog.id, catalogFixture),
        ])
        if outcome == "created" { h.peer.write(created(session)) }
        h.peer.write(event("session/labeled", ["session_id": top, "label": "Marked"]))
        await waitUntil { h.session[top]?.label == "Marked" }
        if outcome == "absent" {
            #expect(h.store.shownNewSession?.sessionID == session)
            #expect(h.store.draft(session) == "Go.")
            #expect(h.store.selection == nil)
        } else {
            #expect(h.store.newSession == nil)
            #expect(h.store.selection == session)
            #expect(h.store.draft(session) == "Go.")
            #expect(h.store.chat(session).error == "check this session's settings, then send")
            #expect(h.peer.request().method == "session/get", "no session/send")
        }
    }

    @Test func aPendingProbeIsAskedAgainOnTheNextConnection() async {
        let h = Harness()
        await h.connect()
        h.store.openNewSession()
        #expect(h.peer.request().method == "workspace/get")
        await h.reconnect()
        #expect([h.peer.request().method, h.peer.request().method, h.peer.request().method]
            == ["workspace/list", "harness/list", "workspace/get"])
    }

    @Test func aRefusedFirstSendReturnsTheTextToTheSession() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let attached = attachToDraft(h)
        h.store.create()
        let request = h.peer.request()
        let session = request.params["session_id"] as! String
        h.peer.write([created(session), reply(request.id, ["session_id": session])])
        await waitUntil { h.store.newSession == nil }
        let send = h.peer.request()
        h.peer.write(refuse(send.id, "claude is not installed"))
        await waitUntil { h.store.chat(session).error != nil }
        #expect(h.store.draft(session) == "Go.")
        #expect(h.store.chat(session).images == attached)
        #expect(h.store.chat(session).error == "claude is not installed")
    }

    @Test func removingTheDraftsWorkspaceEndsIt() async {
        let h = Harness()
        await h.connect()
        await openDraft(h, repository: false)
        let id = draftID(h)
        _ = attachToDraft(h)
        #expect(h.store.chats[id] != nil)
        h.peer.write(event("workspace/removed", ["workspace_id": workspace]))
        await waitUntil { h.store.newSession == nil }
        #expect(h.store.chats[id] == nil)
        #expect(h.store.draft(id) == "")
    }

    @Test func aListingWithoutTheDraftsWorkspaceEndsIt() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]))
        await openDraft(h, repository: false)
        let id = draftID(h)
        await h.reconnect()
        let list = h.peer.request()
        let catalog = h.peer.request()
        var without = listingFixture
        without["workspaces"] = [["workspace_id": "other", "path": "/tmp/other", "sessions": []]]
        h.peer.write([reply(list.id, without), reply(catalog.id, catalogFixture)])
        await waitUntil { h.store.listing?.order[workspace] == nil }
        #expect(h.store.newSession == nil)
        #expect(h.store.chats[id] == nil)
        #expect(h.store.draft(id) == "")
    }

    @Test func aRefusedProbeLeavesTheDraftWithoutAWorktree() async {
        let h = Harness()
        await h.connect()
        h.store.openNewSession()
        let probe = h.peer.request()
        h.store.setDraft(draftID(h), "Go.")
        h.peer.write(refuse(probe.id, "workspace not found"))
        await waitUntil { h.store.newSession?.repository == .known(false) }
        #expect(!h.store.newSession!.offersWorktree)
        #expect(h.store.canCreate)
    }

    // MARK: Sidebar actions

    @Test func archivingNeedsAQuietFamily() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.canArchive(top) && h.store.canArchive(pinned))
        h.peer.write(update("Y18hoPbASeo", ["type": "state", "state": "running"]))
        await waitUntil { h.session["Y18hoPbASeo"]?.state == .running }
        #expect(!h.store.canArchive(top), "a grandchild runs")
        #expect(!h.store.canArchive("Pse3KU84w58"))
        #expect(h.store.canArchive(pinned))
        #expect(!h.store.canArchive("Tg1qhqfJq47"), "already archived")
    }

    @Test func unarchivingNeedsAnUnarchivedParent() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.canUnarchive("Tg1qhqfJq47"))
        #expect(!h.store.canUnarchive(top), "not archived")
        h.peer.write([
            event("session/archived", ["session_id": top]),
            event("session/archived", ["session_id": "Pse3KU84w58"]),
        ])
        await waitUntil { h.session["Pse3KU84w58"]?.archived == true }
        #expect(h.store.canUnarchive(top))
        #expect(!h.store.canUnarchive("Pse3KU84w58"))
    }

    @Test func pinningAndDeletingFollowTheFamily() async {
        let h = Harness()
        await h.connect()
        #expect(h.store.canPin(top) && h.store.canPin(pinned))
        #expect(!h.store.canPin("Pse3KU84w58"), "a child")
        #expect(!h.store.canDestroy(top) && !h.store.canDestroy("Pse3KU84w58"), "they have children")
        #expect(h.store.canDestroy("Y18hoPbASeo") && h.store.canDestroy("Tg1qhqfJq47"))
    }

    @Test func aWorkspaceWithAnArchivedSessionCannotBeRemoved() async {
        let h = Harness()
        await h.connect(listing(workspaces: [
            ["workspace_id": "empty", "path": "/tmp/empty", "sessions": []],
            ["workspace_id": "old", "path": "/tmp/old", "sessions": [[
                "session_id": "o", "label": "o", "harness": "claude", "directory": "/tmp/old", "state": "parked",
                "archived": true,
            ]]],
        ]))
        #expect(h.store.canRemoveWorkspace("empty"))
        #expect(!h.store.canRemoveWorkspace("old"))
        #expect(!h.store.canRemoveWorkspace(workspace))
    }

    @Test func nothingActsWhileTheLinkIsDown() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "empty", "path": "/tmp/empty", "sessions": []]]))
        h.peer.close()
        await waitUntil { if case .down = h.store.link { true } else { false } }
        #expect(!h.store.canArchive(pinned) && !h.store.canPin(pinned) && !h.store.canDestroy("Y18hoPbASeo"))
        #expect(!h.store.canUnarchive("Tg1qhqfJq47") && !h.store.canRemoveWorkspace("empty"))
        #expect(!h.store.canAddWorkspace)
    }

    @Test func eachActionSendsItsRequestAndSettlesByItsReply() async {
        let h = Harness()
        await h.connect()
        let actions: [(() -> Void, String, [String: String])] = [
            ({ h.store.archive(pinned) }, "session/archive", ["session_id": pinned]),
            ({ h.store.unarchive("Tg1qhqfJq47") }, "session/unarchive", ["session_id": "Tg1qhqfJq47"]),
            ({ h.store.unpin(pinned) }, "session/unpin", ["session_id": pinned]),
            ({ h.store.pin(top) }, "session/pin", ["session_id": top]),
            ({ h.store.addWorkspace(path: "/tmp/new") }, "workspace/create", ["path": "/tmp/new"]),
        ]
        for (act, method, params) in actions {
            act()
            let request = h.peer.request()
            #expect(request.method == method)
            #expect(request.params as? [String: String] == params)
            h.peer.write(reply(request.id, [String: Any]()))
            await waitUntil { h.store.actions.isEmpty }
        }
        #expect(h.store.failure == nil)
    }

    @Test func aBusyTargetOffersNothingAndARefusalRaisesTheAlert() async {
        let h = Harness()
        await h.connect()
        h.store.archive(pinned)
        let request = h.peer.request()
        #expect(h.store.busy(pinned))
        #expect(!h.store.canArchive(pinned) && !h.store.canPin(pinned) && !h.store.canDestroy(pinned))
        h.peer.write(refuse(request.id, "session is busy"))
        await waitUntil { h.store.failure != nil }
        #expect(h.store.failure == "session is busy")
        #expect(!h.store.busy(pinned) && h.store.canArchive(pinned))
        h.store.dismissFailure()
        #expect(h.store.failure == nil)
    }

    @Test func deletingHidesTheSessionUntilOxdAnswers() async {
        let h = Harness()
        await h.connect()
        h.store.askToDestroy("Y18hoPbASeo")
        #expect(h.store.confirmation == .destroy("Y18hoPbASeo"))
        h.store.confirm()
        let request = h.peer.request()
        #expect(request.method == "session/destroy")
        #expect(request.params as? [String: String] == ["session_id": "Y18hoPbASeo"])
        #expect(h.store.confirmation == nil)
        #expect(h.store.hidden == ["Y18hoPbASeo"])
        func shown(_ nodes: [SessionNode]) -> [String] { nodes.flatMap { [$0.id] + shown($0.children ?? []) } }
        #expect(!shown(h.store.tree(workspace)).contains("Y18hoPbASeo"))
        h.peer.write(refuse(request.id, "worktree has uncommitted changes"))
        await waitUntil { h.store.failure != nil }
        #expect(h.store.hidden.isEmpty)
    }

    @Test func removingAWorkspaceHidesItUntilOxdAnswers() async {
        let h = Harness()
        await h.connect(listing(workspaces: [["workspace_id": "empty", "path": "/tmp/empty", "sessions": []]]))
        h.store.askToRemoveWorkspace("empty")
        h.store.confirm()
        let request = h.peer.request()
        #expect(request.method == "workspace/remove")
        #expect(request.params as? [String: String] == ["workspace_id": "empty"])
        #expect(!h.store.shownWorkspaces.contains { $0.id == "empty" })
        h.peer.write(refuse(request.id, "workspace has sessions"))
        await waitUntil { h.store.failure != nil }
        #expect(h.store.shownWorkspaces.contains { $0.id == "empty" })
    }

    @Test func confirmingAnActionNoLongerAvailableSendsNothing() async {
        let h = Harness()
        await h.connect()
        h.store.askToDestroy(pinned)
        h.peer.write(created("child").replacingOccurrences(of: "\"state\"", with: "\"child\":{\"parent_id\":\"\(pinned)\"},\"state\""))
        await waitUntil { h.session["child"] != nil }
        h.store.confirm()
        #expect(h.store.confirmation == nil)
        h.store.archive(top)
        #expect(h.peer.request().method == "session/archive", "the destroy was not sent")
    }

    @Test func aLostConnectionEndsEveryActionWithTheAlert() async {
        let h = Harness()
        await h.connect()
        h.store.archive(pinned)
        h.store.askToDestroy("Y18hoPbASeo")
        h.store.confirm()
        _ = h.peer.request()
        _ = h.peer.request()
        #expect(h.store.actions.count == 2)
        await h.reconnect()
        #expect(h.store.actions.isEmpty)
        #expect(h.store.hidden.isEmpty)
        #expect(h.store.failure == "lost connection to oxd")
    }
}

