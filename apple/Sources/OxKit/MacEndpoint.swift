import Foundation
import Network

// MacEndpoint is where the iPhone reaches oxd on the Mac: a host and a TCP
// port. Its address, host:port, is what the iPhone saves and what the code in
// Ox.app's Settings carries.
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

    // init?(code:) reads the text of a scanned code, which holds an IPv4 or
    // IPv6 literal and a port as address does; any other text is nil.
    public init?(code: String) {
        guard let split = code.lastIndex(of: ":") else { return nil }
        let host = String(code[..<split])
        let port = String(code[code.index(after: split)...])
        guard IPv4Address(host) != nil || IPv6Address(host) != nil, port.allSatisfy(\.isASCII), port.allSatisfy(\.isNumber)
        else { return nil }
        self.init(host: host, port: port)
    }

    public var address: String { "\(host):\(port)" }
}

// IPhoneListener is iphone/addresses' reply: the iPhone port, absent when oxd
// has none configured, and the Tailscale addresses it listens on.
public struct IPhoneListener: Sendable, Equatable, Decodable {
    public let port: UInt16?
    public let addresses: [String]

    public init(port: UInt16?, addresses: [String]) {
        self.port = port
        self.addresses = addresses
    }

    // endpoint is the first IPv4 address with the port, else the first
    // address; nil without a port or an address.
    public var endpoint: MacEndpoint? {
        guard let port, let host = addresses.first(where: { !$0.contains(":") }) ?? addresses.first else { return nil }
        return MacEndpoint(host: host, port: String(port))
    }
}
