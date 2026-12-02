import Foundation
import Network

// Network delivers state, reads, and write completions on queue. It is the
// only queue that reads or changes the phase and partial line.
final class TCPConnection: @unchecked Sendable {
    private enum Phase {
        case connecting
        case ready
        case closed
    }

    private let socket: NWConnection
    private let queue = DispatchQueue(label: "ox.tcp")
    private var phase = Phase.connecting
    private var frame = LineFramer()
    private var onClose: (@Sendable (String) -> Void)?

    init(host: String, port: UInt16) {
        let options = NWProtocolTCP.Options()
        options.enableKeepalive = true
        options.keepaliveIdle = 15
        options.keepaliveInterval = 5
        options.keepaliveCount = 3
        socket = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(integerLiteral: port),
                              using: NWParameters(tls: nil, tcp: options))
    }

    func start(
        ready: @escaping @Sendable () -> Void,
        receive: @escaping @Sendable (inout LineFramer, Data) -> Void,
        closed: @escaping @Sendable (String) -> Void
    ) {
        queue.async { [self] in
            self.onClose = closed
            self.socket.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready where self.phase == .connecting:
                    self.phase = .ready
                    ready()
                    self.read(receive)
                case .failed(let error), .waiting(let error):
                    self.finish(error.localizedDescription)
                default:
                    break
                }
            }
            self.socket.start(queue: self.queue)
            self.queue.asyncAfter(deadline: .now() + .seconds(10)) { [weak self] in
                guard let self, self.phase == .connecting else { return }
                self.finish("connection to oxd timed out")
            }
        }
    }

    func cancel() {
        queue.async { self.finish("connection to oxd closed") }
    }

    func send(_ data: Data) {
        queue.async { [self] in
            guard self.phase == .ready else { return }
            self.socket.send(content: data, completion: .contentProcessed { [weak self] error in
                if let error { self?.finish(error.localizedDescription) }
            })
        }
    }

    private func read(_ receive: @escaping @Sendable (inout LineFramer, Data) -> Void) {
        socket.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, eof, error in
            guard let self, self.phase == .ready else { return }
            if let data { receive(&self.frame, data) }
            if let error {
                self.finish(error.localizedDescription)
            } else if eof {
                self.finish("oxd closed the connection")
            } else {
                self.read(receive)
            }
        }
    }

    private func finish(_ reason: String) {
        guard phase != .closed else { return }
        phase = .closed
        socket.cancel()
        let closed = onClose
        onClose = nil
        closed?(reason)
    }
}
