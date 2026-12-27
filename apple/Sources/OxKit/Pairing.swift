import CryptoKit
import Foundation
import Network

// Pairing is what a device keeps of a computer it paired with: where it
// reaches oxd, the fingerprint of the certificate oxd serves, and the secret
// both prove they hold. The code in the computer's Ox Settings carries it all;
// the host and port are the user's to change, and so is the name, which no code
// has.
//
// The certificate's signature is elliptic-curve, the only kind the system's
// TLS accepts, so trust does not rest on it alone: each side's proof is a
// MAC, keyed with the secret, of keying material its TLS connection exports.
// The material differs on every connection and is known only to its two
// ends, so a proof passes on no other connection, such as one to an impostor
// serving a forged certificate.
public struct Pairing: Hashable, Sendable, Codable {
    public private(set) var host: String
    public private(set) var port: UInt16
    public private(set) var name: String?
    private let fingerprint: Data
    private let secret: Data

    // init?(code:) reads the text of a scanned code; any other text is nil.
    public init?(code: String) {
        guard let url = URLComponents(string: code), url.scheme == "ox", let host = url.host,
              let port = url.port.flatMap(UInt16.init(exactly:)), port > 0,
              let fingerprint = url.value("fingerprint"), fingerprint.count == SHA256.byteCount,
              let secret = url.value("secret"), secret.count == SHA256.byteCount
        else { return nil }
        self.host = host.trimmingCharacters(in: ["[", "]"])
        self.port = port
        self.fingerprint = fingerprint
        self.secret = secret
    }

    // id names the pairing wherever the user points its endpoint.
    public var id: String {
        fingerprint.map { String(format: "%02x", $0) }.joined()
    }

    // accepts is whether certificate, in DER, is the one the code named.
    func accepts(certificate: Data) -> Bool {
        Data(SHA256.hash(data: certificate)) == fingerprint
    }

    // label is what the app calls the computer: its name, or else its IP or
    // its host name without the domain.
    public var label: String {
        if let name { return name }
        if IPv4Address(host) != nil || IPv6Address(host) != nil { return host }
        return host.split(separator: ".").first.map(String.init) ?? host
    }

    // named is the pairing with name, or with none when that is empty.
    public func named(_ name: String) -> Pairing {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var named = self
        named.name = name.isEmpty ? nil : name
        return named
    }

    // moved is the pairing with the computer reached at the entered host and port,
    // or nil when they aren't a host and a port.
    public func moved(host: String, port: String) -> Pairing? {
        let host = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty, let port = UInt16(port.trimmingCharacters(in: .whitespacesAndNewlines)), port > 0
        else { return nil }
        var moved = self
        (moved.host, moved.port) = (host, port)
        return moved
    }

    // authentication is the line that proves the device holds the secret on
    // the connection that exported material under deviceLabel.
    func authentication(_ material: Data) -> Data {
        let proof = Data(HMAC<SHA256>.authenticationCode(for: material, using: SymmetricKey(data: secret)))
        return Data(#"{"proof":"\#(proof.base64EncodedString())"}"#.utf8) + [0x0A]
    }

    // admitted is whether line is oxd's answer to authentication proving that
    // it holds the secret on the connection that exported material under
    // daemonLabel. An answer that refuses the device carries no proof.
    func admitted(by line: Data, _ material: Data) -> Bool {
        struct Answer: Decodable { let proof: Data }
        guard let answer = try? JSONDecoder().decode(Answer.self, from: line) else { return false }
        return HMAC<SHA256>.isValidAuthenticationCode(
            answer.proof, authenticating: material, using: SymmetricKey(data: secret))
    }

    // The labels each side's keying material is exported under.
    static let deviceLabel = "EXPERIMENTAL-ox-device"
    static let daemonLabel = "EXPERIMENTAL-ox-daemon"
}

extension URLComponents {
    // value is the bytes query item name holds in unpadded URL-safe Base64.
    fileprivate func value(_ name: String) -> Data? {
        guard let text = queryItems?.first(where: { $0.name == name })?.value else { return nil }
        let standard = text.replacing("-", with: "+").replacing("_", with: "/")
        return Data(base64Encoded: standard + String(repeating: "=", count: (4 - standard.count % 4) % 4))
    }
}

// DevicePairing is oxd's pairing: the code a device scans to pair with it,
// absent when oxd has no port for devices.
public struct DevicePairing: Sendable, Equatable {
    public let code: String?

    // address is where the code sends the device.
    public var address: String? {
        code.flatMap(Pairing.init(code:)).map { "\($0.host):\($0.port)" }
    }
}
