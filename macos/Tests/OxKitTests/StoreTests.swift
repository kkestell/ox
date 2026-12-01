import Foundation
import Testing
@testable import OxKit

// Harness runs a store whose every dial makes a socket pair; the test drives
// the other end of each as oxd.
@MainActor
private final class Harness {
    var peers: [Peer] = []
    // errorAtDial records, for each dial, the error of the link it replaces.
    var errorAtDial: [String?] = []
    var store: Store!

    init() {
        store = Store(dial: { [unowned self] in
            if case .down(let error) = self.store.link { self.errorAtDial.append(error) }
            let (ours, theirs) = socketPair()
            peers.append(Peer(fd: theirs))
            return ours
        }, retryDelay: .zero)
    }

    var peer: Peer { peers.last! }

    // connect starts the store and answers its workspace/list with listing.
    func connect(_ listing: [String: Any] = listingFixture) async {
        store.start()
        let request = peer.request()
        #expect(request.method == "workspace/list")
        peer.write(reply(request.id, listing))
        await waitUntil { self.store.listing != nil }
    }

    // open selects a session and answers its session/get with history.
    func open(_ session: String, history: [[String: Any]]) async {
        store.select(session)
        let request = peer.request()
        #expect(request.method == "session/get")
        #expect(request.params["session_id"] as? String == session)
        peer.write(reply(request.id, ["queued": [], "history": history]))
        await waitUntil { self.live != nil }
    }

    var live: Transcript? {
        if case .live(_, let transcript) = store.transcript { transcript } else { nil }
    }

    var session: [String: Session] { store.listing?.sessions ?? [:] }
}

// listingFixture is list.jsonl's workspace/list result.
private var listingFixture: [String: Any] { json(fixture("list.jsonl")[0])["result"] as! [String: Any] }

private let workspace = "8hshwfpcuC3"
private let pinned = "C4wYpLfLEVk"
private let top = "iEc9box6muF"

private func prompt(_ text: String) -> [String: Any] { ["type": "prompt", "message_id": "m", "text": text] }
private func delta(_ text: String) -> [String: Any] { ["type": "text_delta", "message_id": "m", "text": text] }

@MainActor
@Suite(.timeLimit(.minutes(1))) struct StoreTests {
    @Test func updatesBeforeTheSnapshotAreInItAndAfterApply() async {
        let h = Harness()
        await h.connect()
        h.store.select(pinned)
        let request = h.peer.request()
        h.peer.write([
            update(pinned, delta("A")),
            reply(request.id, ["queued": [], "history": [prompt("Go."), delta("A")]]),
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
            reply(first.id, ["queued": [], "history": [prompt("First.")]]),
            event("session/labeled", ["session_id": pinned, "label": "Marked"]),
        ])
        await waitUntil { h.session[pinned]?.label == "Marked" }
        guard case .loading(pinned, _, nil) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        h.peer.write(reply(second.id, ["queued": [], "history": [prompt("Second.")]]))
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
        let get = h.peer.request()
        #expect(list.method == "workspace/list")
        #expect(get.method == "session/get")
        #expect(get.params["session_id"] as? String == pinned)
        guard case .loading(pinned, _, let previous?) = h.store.transcript else {
            Issue.record("transcript is \(h.store.transcript)")
            return
        }
        #expect(previous.rows == before)
        h.peer.write([
            reply(list.id, listingFixture),
            reply(get.id, ["queued": [], "history": [prompt("Before."), delta("After.")]]),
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
}
