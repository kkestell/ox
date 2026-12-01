import Foundation
@testable import OxKit

// fixture is the lines of a file recorded from make dev's oxd.
func fixture(_ name: String) -> [String] {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/\(name)")
    return try! String(contentsOf: url, encoding: .utf8).split(separator: "\n").map(String.init)
}

// png is the shortest data that passes as a PNG image: its signature.
let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

// gif is the shortest data that passes as a GIF image.
let gif = Data("GIF89a".utf8)

// image is an attachment of a PNG.
func image() -> Attachment { Attachment(data: png)! }

// json parses a line into an object, and line serializes one.
func json(_ line: String) -> [String: Any] {
    try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
}

func line(_ object: [String: Any]) -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
}

// reply is a result line for request id.
func reply(_ id: Int, _ result: Any) -> String {
    line(["jsonrpc": "2.0", "id": id, "result": result])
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

func socketPair() -> (Int32, Int32) {
    var fds: [Int32] = [0, 0]
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0)
    return (fds[0], fds[1])
}

// Peer is the test's end of a socket, standing in for oxd.
final class Peer {
    private(set) var fd: Int32
    private var buffer: [UInt8] = []

    init(fd: Int32) {
        self.fd = fd
    }

    deinit {
        if fd >= 0 { Darwin.close(fd) }
    }

    func close() {
        Darwin.close(fd)
        fd = -1
    }

    func write(_ lines: [String]) {
        write(raw: lines.map { $0 + "\n" }.joined())
    }

    func write(raw text: String) {
        let data = Array(text.utf8)
        var offset = 0
        while offset < data.count {
            let n = data[offset...].withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
            precondition(n > 0)
            offset += n
        }
    }

    func write(_ line: String) { write([line]) }

    // request reads the next request the client wrote.
    func request() -> (id: Int, method: String, params: [String: Any]) {
        while true {
            if let newline = buffer.firstIndex(of: 0x0A) {
                let object = try! JSONSerialization.jsonObject(with: Data(buffer[..<newline])) as! [String: Any]
                buffer.removeFirst(newline + 1)
                return (object["id"] as! Int, object["method"] as! String, object["params"] as? [String: Any] ?? [:])
            }
            var chunk = [UInt8](repeating: 0, count: 4096)
            let n = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            precondition(n > 0, "the client closed the connection")
            buffer += chunk[..<n]
        }
    }

    func shut() {
        shutdown(fd, SHUT_RDWR)
    }
}
