import Foundation
import Network
import os
import Security

/// The version of `urd`'s protocol this app speaks.
private let protocolVersion = 30

/// One of `urd`'s sessions.
struct Session: Decodable, Identifiable {
    let id: Int
    let name: String
    let title: String
    let archived: Bool
    let state: State

    /// What a session is doing, by the name `urd` gives it.
    struct State: Decodable {
        let name: String

        /// `urd` sends a state that has details as an object, whose one key is the name.
        init(from decoder: any Decoder) throws {
            if let name = try? decoder.singleValueContainer().decode(String.self) {
                self.name = name
            } else {
                name = try decoder.container(keyedBy: Name.self).allKeys.first?.stringValue ?? ""
            }
        }

        private struct Name: CodingKey {
            let stringValue: String
            var intValue: Int? { nil }
            init(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }
    }
}

/// The computer that answered isn't the one this device paired with, or no longer pairs with it.
struct Unpaired: Error {}

/// Why a connection ended, in words for the user.
struct Disconnected: LocalizedError {
    let errorDescription: String?
}

/// Connects to the `urd` that `pairing` names and shows its sessions, then shows them again at each
/// change. It returns only by throwing, once the connection ends.
func watchSessions(of pairing: Pairing, show: @MainActor @Sendable ([Session]) -> Void) async throws {
    let network = try await open(pairing)
    let lines = LineReader(network)
    try await network.send(line(Hello(
        protocol: protocolVersion, name: "ios", build: "0.1", pid: ProcessInfo.processInfo.processIdentifier)))
    let hello = try await JSONDecoder().decode(Reply.self, from: lines.next())
    if let message = hello.message { throw Disconnected(errorDescription: message) }

    try await network.send(Data(#"{"id":1,"type":"watch_sessions"}"#.utf8) + [0x0A])
    var sessions: [Int: Session] = [:]
    var listed = false
    while true {
        let reply = try await JSONDecoder().decode(Reply.self, from: lines.next())
        if let session = reply.session { sessions[session.id] = session }
        if reply.type == "snapshot_end" { listed = true }
        if listed { await show(sessions.values.filter { !$0.archived }.sorted { $0.id > $1.id }) }
    }
}

private struct Hello: Encodable {
    let `protocol`: Int
    let name: String
    let build: String
    let pid: Int32
}

private struct Proof: Encodable {
    let proof: Data
}

/// `urd`'s answer to this device's proof: its own, or none if it refuses the device.
private struct Answer: Decodable {
    let proof: Data?
}

private struct Reply: Decodable {
    let type: String
    let message: String?
    let session: Session?
}

private func line(_ message: some Encodable) throws -> Data {
    try JSONEncoder().encode(message) + [0x0A]
}

/// A TLS 1.3 connection to the `urd` that `pairing` names, once each side has proved to the other
/// that it holds the secret.
private func open(_ pairing: Pairing) async throws -> NetworkConnection<TLS> {
    let impostor = OSAllocatedUnfairLock(initialState: false)
    let network = NetworkConnection(
        to: .hostPort(host: NWEndpoint.Host(pairing.host), port: NWEndpoint.Port(integerLiteral: pairing.port))
    ) {
        TLS {
            TCP().keepalive(idleTimeInSeconds: 15, count: 3, intervalInSeconds: 5)
        }
        .version(min: .TLSv13)
        // The fingerprint stands in for a chain to a root and for the name dialed.
        .certificateValidator { _, trust in
            let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate]
            let accepted = chain?.first.map { pairing.accepts(certificate: SecCertificateCopyData($0) as Data) } ?? false
            impostor.withLock { $0 = !accepted }
            return accepted
        }
    }
    let (states, updates) = AsyncStream.makeStream(of: NetworkConnection<TLS>.State.self)
    network.onStateUpdate { _, state in updates.yield(state) }

    // A connection starts at its first receive.
    async let answer = LineReader(network).next()
    connecting: for await state in states {
        switch state {
        case .ready: break connecting
        case .waiting(let error), .failed(let error):
            throw impostor.withLock { $0 } ? Unpaired() : error
        default: continue
        }
    }
    try await network.send(line(Proof(proof: pairing.proof(of: exported(network, Pairing.deviceLabel)))))
    guard let proof = try await JSONDecoder().decode(Answer.self, from: answer).proof,
          try pairing.verify(proof, of: exported(network, Pairing.daemonLabel))
    else { throw Unpaired() }
    return network
}

/// The keying material that `network`'s TLS session exports under `label`.
private func exported(_ network: NetworkConnection<TLS>, _ label: String) throws -> Data {
    guard let tls = network.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata,
          let material = sec_protocol_metadata_create_secret(tls.securityProtocolMetadata, label.utf8.count, label, 32)
    else { throw Disconnected(errorDescription: "The connection has no TLS session.") }
    return Data(material as DispatchData)
}

/// Splits what a connection receives into lines.
private actor LineReader {
    private let network: NetworkConnection<TLS>
    private var received = Data()

    init(_ network: NetworkConnection<TLS>) {
        self.network = network
    }

    func next() async throws -> Data {
        while true {
            if let end = received.firstIndex(of: 0x0A) {
                defer { received.removeSubrange(...end) }
                return received[..<end]
            }
            let content = try await network.receive(atMost: 64 * 1024).content
            guard !content.isEmpty else { throw Disconnected(errorDescription: "The connection closed.") }
            received.append(content)
        }
    }
}
