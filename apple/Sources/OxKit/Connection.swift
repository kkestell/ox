import Foundation
import os
import Synchronization

private let logger = Logger(subsystem: "com.kkestell.ox", category: "connection")

// Connection owns the request IDs and JSON-RPC decoding for one ordered
// stream to oxd. Each transport delivers its reads on one reader.
public final class Connection: Sendable {
    private enum Transport: Sendable {
        case unix(Int32)
        case tcp(TCPConnection)
    }

    private let transport: Transport
    private let state = Mutex(State())

    private struct State {
        var nextID = 1
        var kinds: [Int: ReplyKind] = [:]
    }

    // init takes ownership of a connected Unix socket.
    public init(fd: Int32) {
        transport = .unix(fd)
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    }

    init(host: String, port: UInt16) {
        transport = .tcp(TCPConnection(host: host, port: port))
    }

    deinit {
        switch transport {
        case .unix(let fd): close(fd)
        case .tcp(let tcp): tcp.cancel()
        }
    }

    public func start(ready: @escaping @Sendable () -> Void = {}, deliver: @escaping @Sendable ([Inbound]) -> Void) {
        switch transport {
        case .unix(let fd):
            let thread = Thread { self.readUnix(fd, deliver: deliver) }
            // The reader also reduces the snapshot, including its Markdown.
            thread.stackSize = 8 << 20
            ready()
            thread.start()
        case .tcp(let tcp):
            tcp.start(ready: ready, receive: { [weak self] frame, bytes in
                guard let self else { return }
                self.deliver(bytes, frame: &frame, to: deliver)
            }, closed: { deliver([.closed($0)]) })
        }
    }

    func cancel() {
        switch transport {
        case .unix(let fd): shutdown(fd, SHUT_RDWR)
        case .tcp(let tcp): tcp.cancel()
        }
    }

    // Record the reply kind before writing, so the reader can decode it even
    // if oxd's response arrives before the caller has processed the ID.
    @discardableResult
    public func send(_ request: Request) -> RequestID {
        let id = state.withLock { state in
            let id = RequestID(value: state.nextID)
            state.nextID += 1
            state.kinds[id.value] = request.kind
            return id
        }
        let line = request.line(id: id)
        switch transport {
        case .unix(let fd): writeUnix(fd, line)
        case .tcp(let tcp): tcp.send(line)
        }
        return id
    }

    private func writeUnix(_ fd: Int32, _ line: Data) {
        let written = line.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let n = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { return false }
                offset += n
            }
            return true
        }
        if !written { shutdown(fd, SHUT_RDWR) }
    }

    private func readUnix(_ fd: Int32, deliver: @Sendable ([Inbound]) -> Void) {
        var frame = LineFramer()
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let n = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if n < 0 && errno == EINTR { continue }
            guard n > 0 else {
                let reason = n == 0 ? "oxd closed the connection" : String(cString: strerror(errno))
                deliver([.closed(reason)])
                return
            }
            self.deliver(chunk.prefix(n), frame: &frame, to: deliver)
        }
    }

    private func deliver(_ bytes: some Sequence<UInt8>, frame: inout LineFramer, to deliver: ([Inbound]) -> Void) {
        let batch = frame.decode(bytes) { line in
            do {
                return try decodeLine(line) { id in self.state.withLock { $0.kinds.removeValue(forKey: id.value) } }
            } catch {
                let head = String(decoding: line.prefix(200), as: UTF8.self)
                logger.error("skipped a line from oxd (\(error, privacy: .public)): \(head)")
                return nil
            }
        }
        if !batch.isEmpty { deliver(batch) }
    }
}

// Only the transport's reader mutates this partial line. Bytes already
// scanned for a newline are skipped if a line spans more than one read.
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

// dial connects to oxd's Unix socket at path.
public func dial(path: String) throws -> Int32 {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { throw DialError.pathTooLong(path) }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw DialError.failed(path, String(cString: strerror(errno))) }
    let status = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard status == 0 else {
        let code = errno
        close(fd)
        if code == ENOENT || code == ECONNREFUSED { throw DialError.notListening(path) }
        throw DialError.failed(path, String(cString: strerror(code)))
    }
    return fd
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

// stateDirectory is Ox's directory beneath $XDG_STATE_HOME or ~/.local/state.
private func stateDirectory(environment: [String: String]) -> URL {
    let state = environment["XDG_STATE_HOME"].flatMap { $0.isEmpty ? nil : URL(filePath: $0) }
        ?? URL.homeDirectory.appending(path: ".local/state")
    return state.appending(path: "ox")
}
#endif
