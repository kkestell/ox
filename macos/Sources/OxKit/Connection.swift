import Foundation
import Synchronization

// Connection is one connection to oxd: newline-delimited JSON-RPC over a
// stream socket. Its reader thread decodes each read's lines, replies
// included, and delivers them as one batch, in the order oxd sent them. After
// the connection ends it delivers a last batch ending in .closed. The file
// descriptor closes when the connection is released.
public final class Connection: Sendable {
    private let fd: Int32
    // state holds the next request ID and the kind of each request whose
    // reply has not arrived. send records a kind before writing, and the
    // reader takes it when the reply arrives.
    private let state = Mutex(State())

    private struct State {
        var nextID = 1
        var kinds: [Int: ReplyKind] = [:]
    }

    // init takes a connected stream socket. A write to a closed peer returns
    // EPIPE rather than raising SIGPIPE.
    public init(fd: Int32) {
        self.fd = fd
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    }

    deinit {
        close(fd)
    }

    // start starts the reader thread, which hands deliver each batch.
    public func start(deliver: @escaping @Sendable ([Inbound]) -> Void) {
        let thread = Thread { self.read(deliver: deliver) }
        // Replies are decoded and reduced on this thread, Markdown included.
        thread.stackSize = 8 << 20
        thread.start()
    }

    // send writes a request and returns its ID. A failed write shuts the
    // socket down, which ends the reader, which delivers .closed.
    @discardableResult
    public func send(_ request: Request) -> RequestID {
        let id = state.withLock { state in
            let id = RequestID(value: state.nextID)
            state.nextID += 1
            state.kinds[id.value] = request.kind
            return id
        }
        let line = request.line(id: id)
        let written = line.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let n = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
                if n < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                offset += n
            }
            return true
        }
        if !written { shutdown(fd, SHUT_RDWR) }
        return id
    }

    private func read(deliver: @Sendable ([Inbound]) -> Void) {
        let kinds: @Sendable (RequestID) -> ReplyKind? = { id in
            self.state.withLock { $0.kinds.removeValue(forKey: id.value) }
        }
        var buffer: [UInt8] = []
        var scanned = 0
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        let reason: String
        while true {
            let n = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if n == 0 {
                reason = "oxd closed the connection"
                break
            }
            if n < 0 {
                if errno == EINTR { continue }
                reason = String(cString: strerror(errno))
                break
            }
            buffer.append(contentsOf: chunk[0..<n])
            var batch: [Inbound] = []
            var start = 0
            while let newline = buffer[scanned...].firstIndex(of: 0x0A) {
                let line = Data(buffer[start..<newline])
                start = newline + 1
                scanned = start
                guard !line.isEmpty else { continue }
                do {
                    if let inbound = try decodeLine(line, kinds: kinds) { batch.append(inbound) }
                } catch {
                    let head = String(decoding: line.prefix(200), as: UTF8.self)
                    FileHandle.standardError.write(Data("ox: skipped a line from oxd (\(error)): \(head)\n".utf8))
                }
            }
            buffer.removeFirst(start)
            scanned = buffer.count
            if !batch.isEmpty { deliver(batch) }
        }
        deliver([.closed(reason)])
    }
}

public enum DialError: Error, CustomStringConvertible {
    case pathTooLong(String)
    case failed(String, String)

    public var description: String {
        switch self {
        case .pathTooLong(let path): "the socket path is too long: \(path)"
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
        let reason = String(cString: strerror(errno))
        close(fd)
        throw DialError.failed(path, reason)
    }
    return fd
}

// defaultSocketPath is oxd's socket as internal/paths resolves it: beneath
// $XDG_RUNTIME_DIR, or else beneath $XDG_STATE_HOME or ~/.local/state.
public func defaultSocketPath(environment: [String: String]) -> String {
    if let runtime = environment["XDG_RUNTIME_DIR"], !runtime.isEmpty {
        return runtime + "/ox/oxd.sock"
    }
    return stateDirectory(environment: environment) + "/oxd.sock"
}

// defaultLogPath is the log of an oxd that Ox.app starts, beneath
// $XDG_STATE_HOME or ~/.local/state.
public func defaultLogPath(environment: [String: String]) -> String {
    stateDirectory(environment: environment) + "/oxd.log"
}

// stateDirectory is Ox's directory beneath $XDG_STATE_HOME or ~/.local/state.
private func stateDirectory(environment: [String: String]) -> String {
    let state = environment["XDG_STATE_HOME"].flatMap { $0.isEmpty ? nil : $0 }
        ?? NSHomeDirectory() + "/.local/state"
    return state + "/ox"
}
