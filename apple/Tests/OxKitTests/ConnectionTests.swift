import Foundation
import Testing
@testable import OxKit

// Reader gathers a connection's lines, with the test's Peer on the other
// end. It holds the listener the connection dialed.
private struct Reader {
    let connection: Connection
    let peer: Peer
    private var listener: UnixPeerListener?

    // unix dials a Unix socket the test listens on.
    static func unix() async throws -> Reader {
        let listener = try UnixPeerListener()
        var reader = Reader(try await dial(path: listener.path), peer: try await listener.accept())
        reader.listener = listener
        return reader
    }

    init(_ connection: Connection, peer: Peer) {
        self.connection = connection
        self.peer = peer
    }

    // next returns the next n values, across takes, and the takes' sizes.
    func next(_ n: Int) async -> (values: [Inbound], sizes: [Int]) {
        var values: [Inbound] = []
        var sizes: [Int] = []
        while values.count < n, let lines = await connection.next() {
            values += lines
            sizes.append(lines.count)
        }
        return (values, sizes)
    }
}

private func texts(_ values: [Inbound]) -> [String] {
    values.compactMap { if case .update(_, .textDelta(let text)) = $0 { text } else { nil } }
}

private func delta(_ text: String) -> Inbound { .update("s", .textDelta(text)) }

@Suite struct ConnectionTests {
    @Test func splitLinesArriveWhole() async throws {
        let reader = try await Reader.unix()
        let first = update("s", ["type": "text_delta", "text": "one"])
        let second = update("s", ["type": "text_delta", "text": "two"])
        let cut = second.index(second.startIndex, offsetBy: 20)
        // The first line's arrival shows the reader has read the second
        // line's start, so the second line arrives across two reads.
        try await reader.peer.write(raw: first + "\n" + second[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        let third = update("s", ["type": "text_delta", "text": "three"])
        try await reader.peer.write(raw: second[cut...] + "\n" + third + "\n")
        #expect(texts(await reader.next(1).values) == ["two", "three"])
    }

    @Test func manyLinesInOneWriteArriveInOrderInFewTakes() async throws {
        let reader = try await Reader.unix()
        let lines = (0..<50).map { update("s", ["type": "text_delta", "text": "\($0)"]) }
        try await reader.peer.write(lines)
        let (values, sizes) = await reader.next(50)
        #expect(texts(values) == (0..<50).map { "\($0)" })
        #expect(sizes.count < 50)
    }

    @Test(.timeLimit(.minutes(1))) func tcpFramingOrdersRepliesAndUpdates() async throws {
        let listener = try TCPPeerListener()
        let reader = Reader(try await dial(host: "127.0.0.1", port: listener.port), peer: try await listener.accept())
        let id = reader.connection.send(.workspaceList)
        let listRequest = try await reader.peer.request()
        #expect(listRequest.method == "workspace/list")
        let listing = reply(listRequest.id, ["workspaces": []])
        let cut = listing.index(listing.startIndex, offsetBy: 20)
        try await reader.peer.write(raw: update("s", ["type": "text_delta", "text": "one"]) + "\n" + listing[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        try await reader.peer.write(raw: listing[cut...] + "\n" + update("s", ["type": "text_delta", "text": "two"]) + "\n")
        let values = await reader.next(2).values
        guard case .reply(let listed, .listing(let result))? = values.first else {
            Issue.record("expected listing followed by an update: \(values)")
            return
        }
        #expect(listed == id)
        #expect(result.workspaces.isEmpty)
        #expect(texts(values) == ["two"])
        reader.peer.shut()
        guard case .closed? = await reader.next(1).values.last else {
            Issue.record("the TCP connection did not close")
            return
        }
    }

    @Test func malformedLineIsSkipped() async throws {
        let reader = try await Reader.unix()
        try await reader.peer.write([
            update("s", ["type": "text_delta", "text": "a"]),
            "not json",
            update("s", ["type": "text_delta", "text": "b"]),
        ])
        let (values, _) = await reader.next(2)
        #expect(texts(values) == ["a", "b"])
    }

    @Test func replyDecodesByTheRequestItAnswers() async throws {
        let reader = try await Reader.unix()
        let list = reader.connection.send(.workspaceList)
        let get = reader.connection.send(.sessionGet("s"))
        let listRequest = try await reader.peer.request()
        let getRequest = try await reader.peer.request()
        #expect(listRequest.method == "workspace/list")
        #expect(getRequest.method == "session/get")
        #expect(getRequest.params["session_id"] as? String == "s")
        try await reader.peer.write([
            reply(getRequest.id, [
                "model": "m", "effort": "low", "permission_mode": "manual", "queued": [],
                "history": [["type": "prompt", "text": "Hi.", "time": "2026-11-30T00:00:00Z"]],
            ]),
            reply(listRequest.id, ["workspaces": []]),
            reply(99, ["workspaces": []]),
            update("s", ["type": "parked"]),
        ])
        let (values, _) = await reader.next(3)
        guard values.count == 3,
            case .reply(let first, .transcript(let transcript)) = values[0],
            case .reply(let second, .listing(let listing)) = values[1],
            case .update("s", .parked) = values[2]
        else {
            Issue.record("read \(values)")
            return
        }
        #expect(first == get)
        #expect(second == list)
        #expect(transcript.rows.count == 1)
        #expect(listing.workspaces.isEmpty)
    }

    @Test func closedIsLastAfterThePeerCloses() async throws {
        let reader = try await Reader.unix()
        try await reader.peer.write(update("s", ["type": "parked"]))
        reader.peer.shut()
        let (values, _) = await reader.next(2)
        guard values.count == 2, case .update = values[0], case .closed = values[1] else {
            Issue.record("read \(values)")
            return
        }
    }

    @Test func sendAfterThePeerClosedDeliversClosed() async throws {
        // The test runner ignores SIGPIPE; the app does not.
        let ignored = signal(SIGPIPE, SIG_DFL)
        defer { signal(SIGPIPE, ignored) }
        let reader = try await Reader.unix()
        reader.peer.close()
        reader.connection.send(.workspaceList)
        reader.connection.send(.workspaceList)
        let (values, _) = await reader.next(1)
        guard case .closed? = values.last else {
            Issue.record("read \(values)")
            return
        }
    }

    // A request larger than the socket's buffer leaves send free to return
    // while the peer reads nothing, and the next request follows it.
    @Test(.timeLimit(.minutes(1))) func aLargeRequestDoesNotBlockTheSender() async throws {
        let reader = try await Reader.unix()
        reader.connection.send(.sessionSend("s", text: "", images: [Data(count: 4 << 20)]))
        reader.connection.send(.workspaceList)
        #expect(try await reader.peer.request().method == "session/send")
        #expect(try await reader.peer.request().method == "workspace/list")
    }

    @Test func linesAppendedAcrossBatchesAreTakenTogetherInOrder() async {
        let inbox = Inbox()
        inbox.append([delta("a")])
        inbox.append([delta("b"), delta("c")])
        inbox.append([delta("d")])
        #expect(texts(await inbox.take() ?? []) == ["a", "b", "c", "d"])
    }

    // The taking task runs on the main actor with the test, and take runs on
    // its caller's executor, so one yield lets the take reach its wait.
    @MainActor @Test func aTakeWaitsForTheNextAppend() async {
        let inbox = Inbox()
        let taken = Task { await inbox.take() }
        await Task.yield()
        inbox.append([delta("a")])
        #expect(texts(await taken.value ?? []) == ["a"])
    }

    @Test func finishEndsTakesAfterTheQueuedLines() async {
        let inbox = Inbox()
        inbox.append([delta("a"), .closed("x")])
        inbox.finish()
        inbox.append([delta("late")])
        let lines = await inbox.take() ?? []
        guard lines.count == 2, case .update(_, .textDelta("a")) = lines[0], case .closed("x") = lines[1] else {
            Issue.record("took \(lines)")
            return
        }
        #expect(await inbox.take() == nil)
    }

    @MainActor @Test func finishWakesAWaitingTake() async {
        let inbox = Inbox()
        let taken = Task { await inbox.take() }
        await Task.yield()
        inbox.finish()
        #expect(await taken.value == nil)
    }

    @Test func logPathIsBeneathTheStateDirectory() {
        #expect(defaultLogPath(environment: ["XDG_STATE_HOME": "/state"]) == "/state/ox/oxd.log")
        #expect(defaultLogPath(environment: ["XDG_STATE_HOME": "", "XDG_RUNTIME_DIR": "/run"])
            == NSHomeDirectory() + "/.local/state/ox/oxd.log")
    }
}
