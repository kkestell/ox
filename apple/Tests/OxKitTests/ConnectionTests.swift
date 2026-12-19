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

    @Test(.timeLimit(.minutes(1))) func pairedFramingOrdersRepliesAndUpdates() async throws {
        let listener = try await PairedListener()
        let reader = Reader(try await dial(listener.pairing), peer: try await listener.accept())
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
            Issue.record("the paired connection did not close")
            return
        }
    }

    @Test(.timeLimit(.minutes(1))) func dialRefusesAMacWithAnotherCertificate() async throws {
        let listener = try await PairedListener()
        let code = "ox://127.0.0.1:\(listener.port)?fingerprint=\(base64URL(Data(repeating: 7, count: 32)))"
            + "&secret=\(base64URL(listener.pairing.secret))"
        await #expect(throws: Unpaired.self) { _ = try await dial(try #require(Pairing(code: code))) }
    }

    // An impostor that serves the Mac's certificate still cannot prove the
    // secret.
    @Test(.timeLimit(.minutes(1))) func dialRefusesAMacThatCannotProveTheSecret() async throws {
        let listener = try await PairedListener()
        listener.answer = .forges
        await #expect(throws: Unpaired.self) { _ = try await dial(listener.pairing) }
    }

    // The two proofs are made under different labels, so the iPhone's own
    // proof does not pass as the Mac's.
    @Test(.timeLimit(.minutes(1))) func dialRefusesAMacThatReturnsTheIPhonesProof() async throws {
        let listener = try await PairedListener()
        listener.answer = .reflects
        await #expect(throws: Unpaired.self) { _ = try await dial(listener.pairing) }
    }

    @Test(.timeLimit(.minutes(1))) func dialGivesUpOnAFirstLineLongerThanAProof() async throws {
        let listener = try await PairedListener()
        listener.answer = .floods
        let error = await #expect(throws: ConnectError.self) { _ = try await dial(listener.pairing) }
        #expect(error?.description == "connection to oxd closed")
    }

    @Test(.timeLimit(.minutes(1))) func dialGivesUpOnAWholeFirstLineLongerThanAProof() async throws {
        let listener = try await PairedListener()
        listener.answer = .overlong
        let error = await #expect(throws: ConnectError.self) { _ = try await dial(listener.pairing) }
        #expect(error?.description == "connection to oxd closed")
    }

    // A port that does not speak TLS is no Mac to pair with again.
    @Test(.timeLimit(.minutes(1))) func dialReportsAPortThatIsNotOxdsAsAFailedConnection() async throws {
        let listener = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(listener) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        try withUnsafeMutablePointer(to: &address) { pointer in
            try pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                try #require(bind(listener, $0, length) == 0 && listen(listener, 1) == 0)
                try #require(getsockname(listener, $0, &length) == 0)
            }
        }
        Thread.detachNewThread {
            let accepted = accept(listener, nil, nil)
            guard accepted >= 0 else { return }
            let answer = Array("HTTP/1.1 400 Bad Request\r\n\r\n".utf8)
            _ = write(accepted, answer, answer.count)
            close(accepted)
        }
        let code = "ox://127.0.0.1:\(UInt16(bigEndian: address.sin_port))?fingerprint=\(base64URL(Data(count: 32)))"
            + "&secret=\(base64URL(Data(count: 32)))"
        await #expect(throws: ConnectError.self) { _ = try await dial(try #require(Pairing(code: code))) }
    }

    @Test(.timeLimit(.minutes(1))) func dialReportsThatTheMacNoLongerPairsWithTheIPhone() async throws {
        let listener = try await PairedListener()
        let code = "ox://127.0.0.1:\(listener.port)?fingerprint=\(base64URL(listener.pairing.fingerprint))"
            + "&secret=\(base64URL(Data(repeating: 7, count: 32)))"
        await #expect(throws: Unpaired.self) { _ = try await dial(try #require(Pairing(code: code))) }
    }

    @Test(.timeLimit(.minutes(1))) func dialFailsWhenTheStreamEndsBeforeTheMacsProof() async throws {
        let listener = try await PairedListener()
        listener.answer = .closes
        let error = await #expect(throws: ConnectError.self) { _ = try await dial(listener.pairing) }
        #expect(error?.description == "connection to oxd closed")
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
                "model": "m", "effort": "low", "permission_mode": "manual", "queued": [], "processes": [],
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
        reader.connection.send(.sessionSend("s", .send, text: "", images: [Data(count: 4 << 20)]))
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
