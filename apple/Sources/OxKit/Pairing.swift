import CryptoKit
import Foundation

// Pairing is what the iPhone keeps of the Mac it paired with: where it
// reaches oxd, the fingerprint of the certificate oxd serves, and the secret
// both prove they hold. The code in Ox.app's Settings carries all three; the
// endpoint is the user's to change.
//
// The certificate's signature is elliptic-curve, the only kind the system's
// TLS accepts, so trust does not rest on it alone: each side's proof is a
// MAC, keyed with the secret, of keying material its TLS connection exports.
// The material differs on every connection and is known only to its two
// ends, so a proof passes on no other connection, such as one to an impostor
// serving a forged certificate.
public struct Pairing: Hashable, Sendable, Codable {
    public var endpoint: MacEndpoint
    public let fingerprint: Data
    public let secret: Data

    // init?(code:) reads the text of a scanned code; any other text is nil.
    public init?(code: String) {
        guard let url = URLComponents(string: code), url.scheme == "ox", let host = url.host, let port = url.port,
              let endpoint = MacEndpoint(host: host.trimmingCharacters(in: ["[", "]"]), port: String(port)),
              let fingerprint = url.value("fingerprint"), fingerprint.count == SHA256.byteCount,
              let secret = url.value("secret"), secret.count == SHA256.byteCount
        else { return nil }
        self.endpoint = endpoint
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

    // authentication is the iphone/authenticate request, as a line, that
    // proves the iPhone holds the secret on the connection that exported
    // material under iPhoneLabel.
    func authentication(_ material: Data) -> Data {
        let proof = Data(HMAC<SHA256>.authenticationCode(for: material, using: SymmetricKey(data: secret)))
        return Data(
            #"{"jsonrpc":"2.0","id":0,"method":"iphone/authenticate","params":{"proof":"\#(proof.base64EncodedString())"}}"#
                .utf8) + [0x0A]
    }

    // admitted is whether line is oxd's reply to authentication proving that
    // it holds the secret on the connection that exported material under
    // macLabel. A reply that refuses the iPhone carries no proof.
    func admitted(by line: Data, _ material: Data) -> Bool {
        struct Reply: Decodable {
            struct Result: Decodable { let proof: Data }
            let id: Int
            let result: Result
        }
        guard let reply = try? JSONDecoder().decode(Reply.self, from: line), reply.id == 0 else { return false }
        return HMAC<SHA256>.isValidAuthenticationCode(
            reply.result.proof, authenticating: material, using: SymmetricKey(data: secret))
    }

    // The labels each side's keying material is exported under.
    static let iPhoneLabel = "EXPERIMENTAL-ox-iphone"
    static let macLabel = "EXPERIMENTAL-ox-mac"
}

extension URLComponents {
    // value is the bytes query item name holds in unpadded URL-safe Base64.
    fileprivate func value(_ name: String) -> Data? {
        guard let text = queryItems?.first(where: { $0.name == name })?.value else { return nil }
        let standard = text.replacing("-", with: "+").replacing("_", with: "/")
        return Data(base64Encoded: standard + String(repeating: "=", count: (4 - standard.count % 4) % 4))
    }
}

// IPhonePairing is iphone/pairing's reply: the code an iPhone scans to pair
// with oxd, absent when oxd has no iPhone port.
public struct IPhonePairing: Sendable, Equatable, Decodable {
    public let code: String?

    public init(code: String?) {
        self.code = code
    }

    // address is where the code sends the iPhone.
    public var address: String? {
        code.flatMap(Pairing.init(code:))?.endpoint.address
    }
}
