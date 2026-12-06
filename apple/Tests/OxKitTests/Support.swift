import Foundation
import Observation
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

// TCPPeerListener accepts the same Peer used for Unix tests on a real
// loopback TCP socket. The OS chooses the port so tests can run in parallel.
final class TCPPeerListener: @unchecked Sendable {
    private let fd: Int32
    let port: UInt16

    init() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        try #require(fd >= 0)
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let listening = withUnsafeMutablePointer(to: &address) { address in
            address.withMemoryRebound(to: sockaddr.self, capacity: 1) { addr in
                bind(fd, addr, length) == 0 && getsockname(fd, addr, &length) == 0 && listen(fd, 2) == 0
            }
        }
        if !listening { Darwin.close(fd) }
        try #require(listening, "listen: \(String(cString: strerror(errno)))")
        self.fd = fd
        port = UInt16(bigEndian: address.sin_port)
    }

    deinit { Darwin.close(fd) }

    func accept() async throws -> Peer { try await acceptPeer(fd) }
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
