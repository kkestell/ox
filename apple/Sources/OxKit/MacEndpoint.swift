import Foundation

// MacEndpoint is where the iPhone reaches oxd on the Mac: a host and a TCP
// port.
public struct MacEndpoint: Hashable, Sendable {
    public let host: String
    public let port: UInt16

    public init?(host enteredHost: String, port enteredPort: String) {
        let host = enteredHost.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = enteredPort.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty, let number = UInt16(port), number > 0 else { return nil }
        self.host = host.lowercased()
        self.port = number
    }

    // init?(_:) reads an address, splitting at its last colon so an IPv6 host
    // parses.
    public init?(_ address: String) {
        guard let split = address.lastIndex(of: ":") else { return nil }
        self.init(host: String(address[..<split]), port: String(address[address.index(after: split)...]))
    }

    public var address: String { "\(host):\(port)" }
}

// A MacEndpoint is saved as its address.
extension MacEndpoint: Codable {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        guard let endpoint = MacEndpoint(try container.decode(String.self)) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "not a host and port")
        }
        self = endpoint
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(address)
    }
}
