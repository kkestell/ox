import CryptoKit
import Foundation

/// What a scanned code holds: where to reach `urd`, the fingerprint of the certificate it serves,
/// and the secret that both prove they hold.
///
/// The certificate's signature is elliptic-curve, the only kind the system's TLS accepts, so trust
/// doesn't rest on it alone. Each proof is a MAC, keyed with the secret, of keying material that
/// only the two ends of one connection can derive, so it passes on no other connection.
struct Pairing: Hashable, Codable {
    let host: String
    let port: UInt16
    private let fingerprint: Data
    private let secret: Data

    /// The labels that each side exports its keying material under.
    static let deviceLabel = "EXPERIMENTAL-ur-device"
    static let daemonLabel = "EXPERIMENTAL-ur-daemon"

    init?(code: String) {
        guard let url = URLComponents(string: code), url.scheme == "ur",
              let host = url.host, let port = url.port.flatMap(UInt16.init(exactly:)),
              let fingerprint = url.value("fingerprint"), fingerprint.count == SHA256.byteCount,
              let secret = url.value("secret"), secret.count == SHA256.byteCount
        else { return nil }
        self.host = host
        self.port = port
        self.fingerprint = fingerprint
        self.secret = secret
    }

    /// Whether `certificate`, in DER, is the one the code names.
    func accepts(certificate: Data) -> Bool {
        Data(SHA256.hash(data: certificate)) == fingerprint
    }

    func proof(of material: Data) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: material, using: SymmetricKey(data: secret)))
    }

    func verify(_ proof: Data, of material: Data) -> Bool {
        HMAC<SHA256>.isValidAuthenticationCode(
            proof, authenticating: material, using: SymmetricKey(data: secret))
    }
}

extension URLComponents {
    /// The bytes that query item `name` holds in unpadded URL-safe Base64.
    fileprivate func value(_ name: String) -> Data? {
        guard let text = queryItems?.first(where: { $0.name == name })?.value else { return nil }
        let standard = text.replacing("-", with: "+").replacing("_", with: "/")
        return Data(base64Encoded: standard + String(repeating: "=", count: (4 - standard.count % 4) % 4))
    }
}
