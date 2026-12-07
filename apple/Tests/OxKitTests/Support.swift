import CryptoKit
import Foundation
import Network
import Observation
import Security
import Synchronization
import Testing
@testable import OxKit

// fixture is the lines of a file internal/server's TestFixtures writes from
// what oxd serves.
func fixture(_ name: String) throws -> [String] {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/\(name)")
    return try String(contentsOf: url, encoding: .utf8).split(separator: "\n").map(String.init)
}

// decodedCatalog is harness.jsonl's harness/list result, decoded.
func decodedCatalog() throws -> Catalog {
    let result = try #require(try json(fixture("harness.jsonl")[0])["result"])
    return try JSONDecoder().decode(Catalog.self, from: try JSONSerialization.data(withJSONObject: result))
}

// waitUntil returns once condition holds, checking it each time the
// observable state it reads changes. It fails the test after timeout.
@MainActor
func waitUntil(
    timeout: Duration = .seconds(10), sourceLocation: SourceLocation = #_sourceLocation,
    _ condition: @escaping @MainActor () -> Bool
) async throws {
    let deadline = ContinuousClock.now + timeout
    while !condition() {
        try #require(ContinuousClock.now < deadline, "the condition did not hold within \(timeout)",
            sourceLocation: sourceLocation)
        let wake = Wake()
        let timer = Task {
            try? await Task.sleep(until: deadline)
            wake.resume()
        }
        await withCheckedContinuation { continuation in
            wake.set(continuation)
            withObservationTracking { _ = condition() } onChange: { wake.resume() }
        }
        timer.cancel()
    }
}

// Wake resumes a continuation once, from whichever caller comes first.
private final class Wake: Sendable {
    private let state = Mutex<(continuation: CheckedContinuation<Void, Never>?, resumed: Bool)>((nil, false))

    func set(_ continuation: CheckedContinuation<Void, Never>) {
        let resumed = state.withLock { state in
            if !state.resumed { state.continuation = continuation }
            return state.resumed
        }
        if resumed { continuation.resume() }
    }

    func resume() {
        let continuation = state.withLock { state -> CheckedContinuation<Void, Never>? in
            state.resumed = true
            defer { state.continuation = nil }
            return state.continuation
        }
        continuation?.resume()
    }
}

// png is the shortest data that passes as a PNG image: its signature.
let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

// gif is the shortest data that passes as a GIF image.
let gif = Data("GIF89a".utf8)

// image is an attachment of a PNG.
func image() -> OxKit.Attachment { OxKit.Attachment(data: png)! }

// json parses a line into an object, and line serializes one.
func json(_ line: String) throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
}

func line(_ object: [String: Any]) -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
}

// reply is a result line for request id.
func reply(_ id: Int, _ result: Any) -> String {
    line(["jsonrpc": "2.0", "id": id, "result": result])
}

// refuse is an error line for request id.
func refuse(_ id: Int, _ message: String, code: Int = -32000) -> String {
    line(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": message]])
}

// update is a session/update line.
func update(_ session: String, _ fields: [String: Any]) -> String {
    var params = fields
    params["session_id"] = session
    params["time"] = "2026-11-30T00:00:00Z"
    return line(["jsonrpc": "2.0", "method": "session/update", "params": params])
}

func event(_ method: String, _ params: [String: Any]) -> String {
    line(["jsonrpc": "2.0", "method": method, "params": params])
}

// blocking runs a blocking system call on a dispatch thread, so that it does
// not hold a thread of the Swift concurrency pool that the code the test waits
// on needs to run.
private func blocking<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
    await withCheckedContinuation { continuation in
        DispatchQueue.global().async { continuation.resume(returning: work()) }
    }
}

// Peer is the test's end of a socket, standing in for oxd. A read waits at
// most five seconds for the client. A test drives a Peer from one task at a
// time.
final class Peer: @unchecked Sendable {
    private(set) var fd: Int32
    private var buffer: [UInt8] = []

    init(fd: Int32) {
        self.fd = fd
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    }

    deinit {
        if fd >= 0 { Darwin.close(fd) }
    }

    func close() {
        Darwin.close(fd)
        fd = -1
    }

    func write(_ lines: [String]) async throws {
        try await write(raw: lines.map { $0 + "\n" }.joined())
    }

    func write(raw text: String) async throws {
        let data = Array(text.utf8)
        let fd = fd
        var offset = 0
        while offset < data.count {
            let start = offset
            let (n, error) = await blocking {
                (data[start...].withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }, errno)
            }
            try #require(n > 0, "write: \(String(cString: strerror(error)))")
            offset += n
        }
    }

    func write(_ line: String) async throws { try await write([line]) }

    // request reads the next request the client wrote.
    func request() async throws -> (id: Int, method: String, params: [String: Any]) {
        var scanned = 0
        while true {
            if let newline = buffer[scanned...].firstIndex(of: 0x0A) {
                let line = Data(buffer[..<newline])
                buffer.removeFirst(newline + 1)
                let object = try #require(try JSONSerialization.jsonObject(with: line) as? [String: Any])
                return (
                    try #require(object["id"] as? Int), try #require(object["method"] as? String),
                    object["params"] as? [String: Any] ?? [:]
                )
            }
            scanned = buffer.count
            let fd = fd
            let (chunk, n, error) = await blocking {
                var chunk = [UInt8](repeating: 0, count: 4096)
                let n = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
                return (chunk, n, errno)
            }
            let reason = n == 0 ? "the client closed the connection" : "no request: \(String(cString: strerror(error)))"
            try #require(n > 0, "\(reason)")
            buffer += chunk[..<n]
        }
    }

    // requests reads the next n requests the client wrote.
    func requests(_ n: Int) async throws -> [(id: Int, method: String, params: [String: Any])] {
        var requests: [(id: Int, method: String, params: [String: Any])] = []
        for _ in 0..<n { requests.append(try await request()) }
        return requests
    }

    func shut() {
        shutdown(fd, SHUT_RDWR)
    }
}

// UnixPeerListener listens on a Unix socket in a short temporary directory,
// standing in for oxd, and accepts each connection as a Peer.
final class UnixPeerListener: @unchecked Sendable {
    private var fd: Int32
    private let directory: String
    let path: String

    init() throws {
        var template = Array("/tmp/ox-peer.XXXXXX".utf8CString)
        try #require(mkdtemp(&template) != nil)
        let directory = String(decoding: template.dropLast().map(UInt8.init), as: UTF8.self)
        let path = directory + "/oxd.sock"
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        try #require(fd >= 0)
        let listening = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        } == 0 && listen(fd, 8) == 0
        if !listening { Darwin.close(fd) }
        try #require(listening, "listen: \(String(cString: strerror(errno)))")
        self.fd = fd
        self.directory = directory
        self.path = path
    }

    deinit {
        Darwin.close(fd)
        try? FileManager.default.removeItem(atPath: directory)
    }

    func accept() async throws -> Peer { try await acceptPeer(fd) }

    // close stops listening and leaves the socket file behind.
    func close() {
        Darwin.close(fd)
        fd = -1
    }
}

// acceptPeer accepts the next connection on listener within 5 seconds.
private func acceptPeer(_ listener: Int32) async throws -> Peer {
    let socket = await blocking { () -> Int32? in
        var pending = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
        return poll(&pending, 1, 5000) == 1 ? Darwin.accept(listener, nil, nil) : nil
    }
    let accepted = try #require(socket, "no connection reached the test listener")
    try #require(accepted >= 0)
    return Peer(fd: accepted)
}

// PairedListener stands in for oxd's iPhone port on loopback. It serves TLS
// with the certificate in Fixtures/pairing.p12, a key pair made for these
// tests, answers each connection's iphone/authenticate as answer says when
// it arrives, and hands the test the connection's plain bytes as a Peer.
final class PairedListener: @unchecked Sendable {
    // Answer is how the listener answers iphone/authenticate.
    enum Answer {
        // oxd's: its proof for an iPhone that proves the secret, and a
        // refusal for one that does not.
        case checks
        // An impostor's that serves oxd's certificate without the secret: a
        // proof made with another.
        case forges
        // An impostor's that sends the iPhone's own proof back.
        case reflects
        // An impostor's that sends 64 KB with no line's end and keeps the
        // stream open.
        case floods
        // An impostor's that sends a 5,000-byte first line whole.
        case overlong
        // The end of the stream.
        case closes
    }

    let port: UInt16
    // pairing is what an iPhone that scanned this listener's code holds.
    let pairing: Pairing
    var answer = Answer.checks
    private let secret: SymmetricKey
    private let listener: NWListener
    private let answered: AsyncStream<Result<Peer, any Error>>
    private let queue = DispatchQueue(label: "PairedListener")

    init() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/pairing.p12")
        var items: CFArray?
        let options = [kSecImportExportPassphrase: "ox", kSecImportToMemoryOnly: true] as CFDictionary
        try #require(SecPKCS12Import(try Data(contentsOf: url) as CFData, options, &items) == errSecSuccess)
        let identity = try #require((items as? [[String: Any]])?.first?[kSecImportItemIdentity as String]) as! SecIdentity
        var certificate: SecCertificate?
        try #require(SecIdentityCopyCertificate(identity, &certificate) == errSecSuccess)
        let fingerprint = Data(SHA256.hash(data: SecCertificateCopyData(try #require(certificate)) as Data))

        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, try #require(sec_identity_create(identity)))
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
        let parameters = NWParameters(tls: tls)
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        let (incoming, accepted) = AsyncStream.makeStream(of: NWConnection.self)
        listener.newConnectionHandler = { accepted.yield($0) }
        let (states, updates) = AsyncStream.makeStream(of: NWListener.State.self)
        listener.stateUpdateHandler = { updates.yield($0) }
        listener.start(queue: queue)
        for await state in states {
            if case .ready = state { break }
            if case .failed(let error) = state { throw error }
        }
        self.listener = listener
        let (answered, answers) = AsyncStream.makeStream(of: Result<Peer, any Error>.self)
        self.answered = answered
        port = try #require(listener.port).rawValue
        secret = SymmetricKey(size: .bits256)
        let code = "ox://127.0.0.1:\(port)?fingerprint=\(base64URL(fingerprint))"
            + "&secret=\(base64URL(secret.withUnsafeBytes { Data($0) }))"
        pairing = try #require(Pairing(code: code))
        Task { [weak self] in
            for await connection in incoming {
                Task {
                    do {
                        guard let peer = try await self?.answer(connection) else { return }
                        answers.yield(.success(peer))
                    } catch {
                        answers.yield(.failure(error))
                    }
                }
            }
        }
    }

    deinit { listener.cancel() }

    // accept returns the next answered connection, within 5 seconds.
    func accept() async throws -> Peer {
        try await within5Seconds { [answered] in
            for await peer in answered { return try peer.get() }
            throw CancellationError()
        }
    }

    // answer answers connection's iphone/authenticate and returns its plain
    // bytes as a Peer, which sees the stream end at once unless the iPhone
    // was admitted.
    private func answer(_ connection: NWConnection) async throws -> Peer {
        let (states, updates) = AsyncStream.makeStream(of: NWConnection.State.self)
        connection.stateUpdateHandler = { updates.yield($0) }
        connection.start(queue: queue)
        for await state in states {
            if case .ready = state { break }
            if case .failed(let error) = state { throw error }
            if case .cancelled = state { throw CancellationError() }
        }
        var sockets: [Int32] = [0, 0]
        try #require(socketpair(AF_UNIX, SOCK_STREAM, 0, &sockets) == 0)
        let (relay, peer) = (sockets[0], Peer(fd: sockets[1]))
        let first = try await line(connection)
        let request = try #require(try JSONSerialization.jsonObject(with: first.line) as? [String: Any])
        #expect(request["method"] as? String == "iphone/authenticate")
        let proof = Data(base64Encoded: (request["params"] as? [String: Any])?["proof"] as? String ?? "") ?? Data()
        let admitted = HMAC<SHA256>.isValidAuthenticationCode(
            proof, authenticating: try exported(connection, Pairing.iPhoneLabel), using: secret)
        var reply: [String: Any] = ["jsonrpc": "2.0", "id": try #require(request["id"])]
        switch answer {
        case .checks where admitted:
            reply["result"] = ["proof": try prove(connection, with: secret)]
        case .checks:
            reply["error"] = ["code": -32000, "message": "not paired"]
        case .forges:
            reply["result"] = ["proof": try prove(connection, with: SymmetricKey(size: .bits256))]
        case .reflects:
            reply["result"] = ["proof": proof.base64EncodedString()]
        case .floods:
            connection.send(content: Data(repeating: 0x78, count: 64 * 1024), completion: .contentProcessed { _ in })
            close(relay)
            return peer
        case .overlong:
            connection.send(content: Data(repeating: 0x78, count: 5000) + Data("\n".utf8), completion: .contentProcessed { _ in })
            close(relay)
            return peer
        case .closes:
            connection.cancel()
            close(relay)
            return peer
        }
        let line = try JSONSerialization.data(withJSONObject: reply) + [0x0A]
        guard case .checks = answer, admitted else {
            // The stream ends once the reply is sent.
            connection.send(content: line, completion: .contentProcessed { _ in connection.cancel() })
            close(relay)
            return peer
        }
        connection.send(content: line, completion: .contentProcessed { _ in })
        if !first.rest.isEmpty { _ = first.rest.withUnsafeBytes { write(relay, $0.baseAddress, $0.count) } }
        // Each direction closes a descriptor of its own.
        forward(connection, to: dup(relay))
        // The Peer's shut or close ends the read, which closes the TLS
        // connection.
        Thread.detachNewThread {
            var chunk = [UInt8](repeating: 0, count: 64 * 1024)
            while true {
                let n = read(relay, &chunk, chunk.count)
                guard n > 0 else { break }
                connection.send(content: Data(chunk[..<n]), completion: .contentProcessed { _ in })
            }
            connection.cancel()
            close(relay)
        }
        return peer
    }

    // forward writes what connection receives to socket until either ends,
    // then closes socket.
    private func forward(_ connection: NWConnection, to socket: Int32) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, complete, error in
            if let data, !data.isEmpty {
                _ = data.withUnsafeBytes { write(socket, $0.baseAddress, $0.count) }
            }
            if complete || error != nil {
                shutdown(socket, SHUT_RDWR)
                close(socket)
            } else {
                self?.forward(connection, to: socket)
            }
        }
    }

    // line reads connection's first line and whatever arrived after it.
    private func line(_ connection: NWConnection) async throws -> (line: Data, rest: Data) {
        var buffer = Data()
        while true {
            if let newline = buffer.firstIndex(of: 0x0A) {
                return (buffer[..<newline], buffer[buffer.index(after: newline)...])
            }
            buffer += try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, any Error>) in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, _, error in
                    if let data, !data.isEmpty {
                        continuation.resume(returning: data)
                    } else {
                        continuation.resume(throwing: error ?? NWError.posix(.ECONNRESET))
                    }
                }
            }
        }
    }

    private func prove(_ connection: NWConnection, with key: SymmetricKey) throws -> String {
        Data(HMAC<SHA256>.authenticationCode(for: try exported(connection, Pairing.macLabel), using: key))
            .base64EncodedString()
    }

    // exported is the keying material connection's TLS session exports under
    // label.
    private func exported(_ connection: NWConnection, _ label: String) throws -> Data {
        let tls = try #require(connection.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata)
        let material = sec_protocol_metadata_create_secret(tls.securityProtocolMetadata, label.utf8.count, label, 32)
        return Data(try #require(material) as DispatchData)
    }
}

// base64URL is data in unpadded URL-safe Base64, as a pairing code holds it.
func base64URL(_ data: Data) -> String {
    data.base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
}

// within5Seconds returns work's value, or throws when it takes longer.
private func within5Seconds<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask(operation: work)
        group.addTask {
            try await Task.sleep(for: .seconds(5))
            throw CancellationError()
        }
        defer { group.cancelAll() }
        return try await group.next()!
    }
}
