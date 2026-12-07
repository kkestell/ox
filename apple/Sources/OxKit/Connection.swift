import Foundation
import Network
import os
import Synchronization

private let logger = Logger(subsystem: "com.kkestell.ox", category: "connection")

// Connection is one ordered stream to oxd. It owns the request IDs, each
// pending request's reply decoder, and the JSON-RPC decoding, and reads and
// writes on its own task, off the main actor. next returns the lines read
// since the last call, in order; the last is .closed when the stream ends,
// and none follows once the connection is cancelled.
public final class Connection: Sendable {
    private let inbox: Inbox
    private let ledger: Ledger
    private let outgoing: AsyncStream<(Request, RequestID)>.Continuation
    // io runs the reader and the writer. It holds the network connection, so
    // the stream closes once io ends.
    private let io: Task<Void, Never>

    private init(_ network: NetworkConnection<TCP>) {
        let ledger = Ledger()
        let (requests, outgoing) = AsyncStream.makeStream(of: (Request, RequestID).self)
        let inbox = Inbox()
        io = Task.detached {
            let reason = await withTaskGroup(of: String?.self) { group -> String? in
                group.addTask { await Connection.read(network, ledger, into: inbox) }
                group.addTask { await Connection.write(network, ledger, requests) }
                for await reason in group {
                    if let reason {
                        group.cancelAll()
                        return reason
                    }
                }
                return nil
            }
            if let reason, !Task.isCancelled { inbox.append([.closed(reason)]) }
            inbox.finish()
            outgoing.finish()
        }
        self.ledger = ledger
        self.outgoing = outgoing
        self.inbox = inbox
    }

    deinit {
        cancel()
    }

    // next returns every line read since the last call, in the order oxd sent
    // them, waiting for one when none has arrived. After the last line it
    // returns nil. One task calls next at a time.
    public func next() async -> [Inbound]? { await inbox.take() }

    // The connection's lines end without .closed.
    func cancel() {
        io.cancel()
        outgoing.finish()
    }

    // send takes the next request ID and queues the request for the writer,
    // which encodes it off the main actor.
    @discardableResult
    public func send(_ request: Request) -> RequestID {
        let id = ledger.next()
        outgoing.yield((request, id))
        return id
    }

    // open starts network and returns its connection once it is ready. A
    // connection that fails or waits throws failure's error, and one not
    // ready within 10 seconds times out.
    fileprivate static func open(
        _ network: NetworkConnection<TCP>, failure: @escaping @Sendable (NWError) -> any Error
    ) async throws -> Connection {
        let (states, updates) = AsyncStream.makeStream(of: NetworkConnection<TCP>.State.self)
        network.onStateUpdate { _, state in updates.yield(state) }
        // The reader's first receive starts the network connection.
        let connection = Connection(network)
        let outcome = await withTaskGroup(of: Outcome.self) { group -> Outcome in
            group.addTask {
                for await state in states {
                    switch state {
                    case .ready: return .ready
                    case .waiting(let error), .failed(let error): return .failed(error)
                    case .cancelled: return .closed
                    case .setup, .preparing: continue
                    @unknown default: continue
                    }
                }
                return .closed
            }
            group.addTask {
                do {
                    try await Task.sleep(for: .seconds(10))
                    return .timedOut
                } catch {
                    return .closed
                }
            }
            let first = await group.next()!
            group.cancelAll()
            return first
        }
        updates.finish()
        if case .ready = outcome, !Task.isCancelled { return connection }
        connection.cancel()
        try Task.checkCancellation()
        switch outcome {
        case .ready, .closed: throw ConnectError(description: "connection to oxd closed")
        case .failed(let error): throw failure(error)
        case .timedOut: throw ConnectError(description: "connection to oxd timed out")
        }
    }

    private enum Outcome: Sendable {
        case ready
        case failed(NWError)
        case timedOut
        case closed
    }

    // read decodes what network receives into inbox. It returns why the
    // stream ended, or nil once cancelled.
    private static func read(
        _ network: NetworkConnection<TCP>, _ ledger: Ledger, into inbox: Inbox
    ) async -> String? {
        var frame = LineFramer()
        do {
            while true {
                let (content, metadata) = try await network.receive(atLeast: 1, atMost: 64 * 1024)
                let batch = frame.decode(content) { line in
                    do {
                        return try decodeLine(line) { ledger.take($0) }
                    } catch {
                        let head = String(decoding: line.prefix(200), as: UTF8.self)
                        logger.error("skipped a line from oxd (\(error, privacy: .public)): \(head)")
                        return nil
                    }
                }
                inbox.append(batch)
                if metadata.endOfStream { return "oxd closed the connection" }
            }
        } catch {
            return Task.isCancelled ? nil : error.localizedDescription
        }
    }

    // write sends each queued request in order, recording its reply decoder
    // first, so the reader can decode the reply however soon oxd answers. It
    // returns why a send failed, or nil once cancelled.
    private static func write(
        _ network: NetworkConnection<TCP>, _ ledger: Ledger, _ requests: AsyncStream<(Request, RequestID)>
    ) async -> String? {
        for await (request, id) in requests {
            let definition = request.definition
            ledger.record(id, definition.reply)
            do {
                try await network.send(definition.line(id: id))
            } catch {
                return Task.isCancelled ? nil : error.localizedDescription
            }
        }
        return nil
    }
}

// Inbox is the lines a connection read and its consumer has not taken, in
// order. One task takes at a time.
final class Inbox: Sendable {
    private typealias Taker = CheckedContinuation<[Inbound]?, Never>

    private enum State {
        // open holds the lines not yet taken.
        case open([Inbound])
        // waiting is a take waiting for the next lines.
        case waiting(Taker)
        // finished holds the lines not yet taken once nothing more comes.
        case finished([Inbound])
    }

    private let state = Mutex(State.open([]))

    // append queues lines, or hands them to a take that is waiting. Lines
    // appended after finish are dropped.
    func append(_ lines: [Inbound]) {
        guard !lines.isEmpty else { return }
        let taker = state.withLock { state -> Taker? in
            switch state {
            case .open(var queued):
                // The state lets go of the queue first, so appending to it
                // does not copy it.
                state = .open([])
                queued += lines
                state = .open(queued)
                return nil
            case .waiting(let taker):
                state = .open([])
                return taker
            case .finished:
                return nil
            }
        }
        taker?.resume(returning: lines)
    }

    // finish ends the inbox: a take that is waiting gets nil, and later takes
    // get what is still queued, then nil.
    func finish() {
        let taker = state.withLock { state -> Taker? in
            switch state {
            case .open(let queued):
                state = .finished(queued)
                return nil
            case .waiting(let taker):
                state = .finished([])
                return taker
            case .finished:
                return nil
            }
        }
        taker?.resume(returning: nil)
    }

    // take returns every line queued since the last take, waiting for one
    // when none is queued, or nil once the inbox is finished and empty. It
    // runs on its caller's executor.
    nonisolated(nonsending) func take() async -> [Inbound]? {
        await withCheckedContinuation { (taker: Taker) in
            let taken: [Inbound]?? = state.withLock { state in
                switch state {
                case .open(let queued) where !queued.isEmpty:
                    state = .open([])
                    return .some(queued)
                case .open:
                    state = .waiting(taker)
                    return .none
                case .waiting:
                    preconditionFailure("an inbox has one taker, and a take is already waiting")
                case .finished(let queued) where !queued.isEmpty:
                    state = .finished([])
                    return .some(queued)
                case .finished:
                    return .some(nil)
                }
            }
            if let taken { taker.resume(returning: taken) }
        }
    }
}

// Ledger is a connection's request IDs and the reply decoder of each request
// not yet answered.
private final class Ledger: Sendable {
    private struct State {
        var nextID = 1
        var decoders: [Int: ReplyDecoder] = [:]
    }

    private let state = Mutex(State())

    func next() -> RequestID {
        state.withLock { state in
            let id = RequestID(value: state.nextID)
            state.nextID += 1
            return id
        }
    }

    func record(_ id: RequestID, _ reply: @escaping ReplyDecoder) {
        state.withLock { $0.decoders[id.value] = reply }
    }

    func take(_ id: RequestID) -> ReplyDecoder? {
        state.withLock { $0.decoders.removeValue(forKey: id.value) }
    }
}

// ConnectError is why a connection to oxd did not become ready.
public struct ConnectError: Error, CustomStringConvertible {
    public let description: String
}

public func dial(host: String, port: UInt16) async throws -> Connection {
    let network = NetworkConnection(
        to: .hostPort(host: NWEndpoint.Host(host), port: NWEndpoint.Port(integerLiteral: port))
    ) {
        TCP().keepalive(idleTimeInSeconds: 15, count: 3, intervalInSeconds: 5)
    }
    return try await Connection.open(network) { ConnectError(description: $0.localizedDescription) }
}

// LineFramer splits received bytes into lines and holds the partial last line
// for the connection's reader. Bytes already scanned for a newline are skipped
// when a line spans more than one read.
struct LineFramer {
    private var buffer: [UInt8] = []

    mutating func decode(_ bytes: some Sequence<UInt8>, line: (Data) -> Inbound?) -> [Inbound] {
        var scanned = buffer.count
        var start = 0
        var batch: [Inbound] = []
        buffer.append(contentsOf: bytes)
        while let newline = buffer[scanned...].firstIndex(of: 0x0A) {
            if start != newline, let value = line(Data(buffer[start..<newline])) {
                batch.append(value)
            }
            start = newline + 1
            scanned = start
        }
        buffer.removeFirst(start)
        return batch
    }
}

#if os(macOS)
// DialError is why a dial failed. notListening is a socket with no oxd behind
// it yet: the socket file is missing or refuses the connection.
public enum DialError: Error, CustomStringConvertible {
    case pathTooLong(String)
    case notListening(String)
    case failed(String, String)

    public var description: String {
        switch self {
        case .pathTooLong(let path): "the socket path is too long: \(path)"
        case .notListening(let path): "no oxd is listening at \(path)"
        case .failed(let path, let reason): "could not connect to \(path): \(reason)"
        }
    }
}

public func dial(path: String) async throws -> Connection {
    guard path.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path) else {
        throw DialError.pathTooLong(path)
    }
    let network = NetworkConnection(to: .unix(path: path)) { TCP() }
    return try await Connection.open(network) { error in
        switch error {
        case .posix(.ENOENT), .posix(.ECONNREFUSED): DialError.notListening(path)
        case .posix(let code): DialError.failed(path, String(cString: strerror(code.rawValue)))
        default: DialError.failed(path, error.localizedDescription)
        }
    }
}

// defaultSocketPath is oxd's socket as internal/paths resolves it: beneath
// $XDG_RUNTIME_DIR, or else beneath $XDG_STATE_HOME or ~/.local/state.
public func defaultSocketPath(environment: [String: String]) -> String {
    if let runtime = environment["XDG_RUNTIME_DIR"], !runtime.isEmpty {
        return URL(filePath: runtime).appending(path: "ox/oxd.sock").path(percentEncoded: false)
    }
    return stateDirectory(environment: environment).appending(path: "oxd.sock").path(percentEncoded: false)
}

// defaultLogPath is the log of an oxd that Ox.app starts, beneath
// $XDG_STATE_HOME or ~/.local/state.
public func defaultLogPath(environment: [String: String]) -> String {
    stateDirectory(environment: environment).appending(path: "oxd.log").path(percentEncoded: false)
}

// defaultDraftsPath is the folder of Ox.app's new-session drafts for the oxd
// at the default socket, beneath $XDG_STATE_HOME or ~/.local/state.
public func defaultDraftsPath(environment: [String: String]) -> String {
    stateDirectory(environment: environment).appending(path: "drafts").path(percentEncoded: false)
}

// stateDirectory is Ox's directory beneath $XDG_STATE_HOME or ~/.local/state.
private func stateDirectory(environment: [String: String]) -> URL {
    let state = environment["XDG_STATE_HOME"].flatMap { $0.isEmpty ? nil : URL(filePath: $0) }
        ?? URL.homeDirectory.appending(path: ".local/state")
    return state.appending(path: "ox")
}
#endif
