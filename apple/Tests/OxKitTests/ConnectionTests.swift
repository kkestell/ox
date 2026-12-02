import Foundation
import Testing
@testable import OxKit

// Reader starts a connection on one end of a socket pair and gathers its
// batches, with the test's Peer on the other end.
private struct Reader {
    let connection: Connection
    let peer: Peer
    var batches: AsyncStream<[Inbound]>.AsyncIterator
    var readiness: AsyncStream<Void>.AsyncIterator

    init() throws {
        let (ours, theirs) = try socketPair()
        try self.init(Connection(fd: ours), peer: { Peer(fd: theirs) })
    }

    init(_ connection: Connection, peer: () throws -> Peer) throws {
        self.connection = connection
        let (stream, continuation) = AsyncStream.makeStream(of: [Inbound].self)
        let (ready, readyContinuation) = AsyncStream.makeStream(of: Void.self)
        connection.start(ready: { readyContinuation.yield(()) }) { continuation.yield($0) }
        self.peer = try peer()
        batches = stream.makeAsyncIterator()
        readiness = ready.makeAsyncIterator()
    }

    // next returns the next n values, across batches, and the batches' sizes.
    mutating func next(_ n: Int) async -> (values: [Inbound], sizes: [Int]) {
        var values: [Inbound] = []
        var sizes: [Int] = []
        while values.count < n, let batch = await batches.next() {
            values += batch
            sizes.append(batch.count)
        }
        return (values, sizes)
    }
}

private func texts(_ values: [Inbound]) -> [String] {
    values.compactMap { if case .update(_, .textDelta(let text), _) = $0 { text } else { nil } }
}

@Suite struct ConnectionTests {
    @Test func splitLinesArriveWhole() async throws {
        var reader = try Reader()
        let first = update("s", ["type": "text_delta", "text": "one"])
        let second = update("s", ["type": "text_delta", "text": "two"])
        let cut = second.index(second.startIndex, offsetBy: 20)
        // The first line's arrival shows the reader has read the second
        // line's start, so the second line arrives across two reads.
        try reader.peer.write(raw: first + "\n" + second[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        let third = update("s", ["type": "text_delta", "text": "three"])
        try reader.peer.write(raw: second[cut...] + "\n" + third + "\n")
        #expect(texts(await reader.next(1).values) == ["two", "three"])
    }

    @Test func manyLinesInOneWriteArriveInOrderInOneBatch() async throws {
        var reader = try Reader()
        let lines = (0..<50).map { update("s", ["type": "text_delta", "text": "\($0)"]) }
        try reader.peer.write(lines)
        let (values, sizes) = await reader.next(50)
        #expect(texts(values) == (0..<50).map { "\($0)" })
        #expect(sizes.count < 50)
    }

    @Test(.timeLimit(.minutes(1))) func tcpFramingOrdersRepliesAndUpdates() async throws {
        let listener = try TCPPeerListener()
        var reader = try Reader(Connection(host: "127.0.0.1", port: listener.port), peer: listener.accept)
        _ = await reader.readiness.next()
        let id = reader.connection.send(.workspaceList)
        let listRequest = try reader.peer.request()
        #expect(listRequest.method == "workspace/list")
        let listing = reply(listRequest.id, ["workspaces": []])
        let cut = listing.index(listing.startIndex, offsetBy: 20)
        try reader.peer.write(raw: update("s", ["type": "text_delta", "text": "one"]) + "\n" + listing[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        try reader.peer.write(raw: listing[cut...] + "\n" + update("s", ["type": "text_delta", "text": "two"]) + "\n")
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
        var reader = try Reader()
        try reader.peer.write([
            update("s", ["type": "text_delta", "text": "a"]),
            "not json",
            update("s", ["type": "text_delta", "text": "b"]),
        ])
        let (values, _) = await reader.next(2)
        #expect(texts(values) == ["a", "b"])
    }

    @Test func replyDecodesByTheKindRecordedAtSend() async throws {
        var reader = try Reader()
        let list = reader.connection.send(.workspaceList)
        let get = reader.connection.send(.sessionGet("s"))
        let listRequest = try reader.peer.request()
        let getRequest = try reader.peer.request()
        #expect(listRequest.method == "workspace/list")
        #expect(getRequest.method == "session/get")
        #expect(getRequest.params["session_id"] as? String == "s")
        try reader.peer.write([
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
            case .update("s", .parked, _) = values[2]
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
        var reader = try Reader()
        try reader.peer.write(update("s", ["type": "parked"]))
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
        var reader = try Reader()
        reader.peer.close()
        reader.connection.send(.workspaceList)
        reader.connection.send(.workspaceList)
        let (values, _) = await reader.next(1)
        guard case .closed? = values.last else {
            Issue.record("read \(values)")
            return
        }
    }

    @Test func logPathIsBeneathTheStateDirectory() {
        #expect(defaultLogPath(environment: ["XDG_STATE_HOME": "/state"]) == "/state/ox/oxd.log")
        #expect(defaultLogPath(environment: ["XDG_STATE_HOME": "", "XDG_RUNTIME_DIR": "/run"])
            == NSHomeDirectory() + "/.local/state/ox/oxd.log")
    }
}
