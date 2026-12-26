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
    values.compactMap { if case .response(_, .append(_, let text, _)) = $0 { text } else { nil } }
}

private func appended(_ text: String) -> String {
    answer(1, "append", ["position": 0, "text": text, "complete": false])
}

private func delta(_ text: String) -> Inbound {
    .response(RequestID(value: 1), .append(position: 0, text: text, complete: false))
}

@Suite struct ConnectionTests {
    @Test func splitLinesArriveWhole() async throws {
        let reader = try await Reader.unix()
        let first = appended("one")
        let second = appended("two")
        let cut = second.index(second.startIndex, offsetBy: 20)
        // The first line's arrival shows the reader has read the second
        // line's start, so the second line arrives across two reads.
        try await reader.peer.write(raw: first + "\n" + second[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        let third = appended("three")
        try await reader.peer.write(raw: second[cut...] + "\n" + third + "\n")
        #expect(texts(await reader.next(1).values) == ["two", "three"])
    }

    @Test func manyLinesInOneWriteArriveInOrderInFewTakes() async throws {
        let reader = try await Reader.unix()
        let lines = (0..<50).map { appended("\($0)") }
        try await reader.peer.write(lines)
        let (values, sizes) = await reader.next(50)
        #expect(texts(values) == (0..<50).map { "\($0)" })
        #expect(sizes.count < 50)
    }

    @Test(.timeLimit(.minutes(1))) func pairedFramingOrdersRepliesAndUpdates() async throws {
        let listener = try await PairedListener()
        let reader = Reader(try await dial(listener.pairing), peer: try await listener.accept())
        let id = reader.connection.send(.listHarnesses)
        let request = try await reader.peer.request()
        #expect(request.type == "list_harnesses")
        let listed = answer(request.id, "harnesses", ["harnesses": [["id": "ox", "name": "Ox"]]])
        let cut = listed.index(listed.startIndex, offsetBy: 20)
        try await reader.peer.write(raw: appended("one") + "\n" + listed[..<cut])
        #expect(texts(await reader.next(1).values) == ["one"])
        try await reader.peer.write(raw: listed[cut...] + "\n" + appended("two") + "\n")
        let values = await reader.next(2).values
        guard case .response(id, .harnesses(let harnesses))? = values.first else {
            Issue.record("expected harnesses followed by an append: \(values)")
            return
        }
        #expect(harnesses.map(\.id) == ["ox"])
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
            + "&secret=\(base64URL(listener.secret.withUnsafeBytes { Data($0) }))"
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

    @Test(.timeLimit(.minutes(1))) func dialFailsWhenTheStreamEndsBeforeTheMacsProof() async throws {
        let listener = try await PairedListener()
        listener.answer = .closes
        let error = await #expect(throws: ConnectError.self) { _ = try await dial(listener.pairing) }
        #expect(error?.description == "connection to oxd closed")
    }

    @Test func malformedLineIsSkipped() async throws {
        let reader = try await Reader.unix()
        try await reader.peer.write([
            appended("a"),
            "not json",
            appended("b"),
        ])
        let (values, _) = await reader.next(2)
        #expect(texts(values) == ["a", "b"])
    }

    @Test func aResponseCarriesTheIDOfItsRequest() async throws {
        let reader = try await Reader.unix()
        let first = reader.connection.send(.readChosenModels(.sessions))
        let second = reader.connection.send(.readImage("i"))
        let requests = try await reader.peer.requests(2)
        #expect(requests.map(\.type) == ["read_chosen_models", "read_image"])
        try await reader.peer.write([
            answer(requests[1].id, "image", ["data": png.base64EncodedString()]), refuse(requests[0].id, "No."),
        ])
        let (values, _) = await reader.next(2)
        guard values.count == 2, case .response(second, .image(png)) = values[0],
            case .response(first, .failure("No.")) = values[1]
        else {
            Issue.record("read \(values)")
            return
        }
    }

    @Test func closedIsLastAfterThePeerCloses() async throws {
        let reader = try await Reader.unix()
        try await reader.peer.write(appended("a"))
        reader.peer.shut()
        let (values, _) = await reader.next(2)
        guard values.count == 2, case .response = values[0], case .closed = values[1] else {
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
        reader.connection.send(.listHarnesses)
        reader.connection.send(.listHarnesses)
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
        reader.connection.send(.send(session: "1", text: "", images: [Data(count: 4 << 20)], queued: false))
        reader.connection.send(.listHarnesses)
        #expect(try await reader.peer.request().type == "send")
        #expect(try await reader.peer.request().type == "list_harnesses")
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
        guard lines.count == 2, case .response(_, .append(_, "a", _)) = lines[0], case .closed("x") = lines[1] else {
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
}
