import Foundation
import Testing
@testable import OxKit

// Codes as oxd makes them, for a Mac's local name and for an IPv6 address.
private let fingerprint = "t6i35GHzzJBJwwMP1a_nX3yZUtj03uJ5SuBDnSKcdrw"
private let secret = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
private let named = "ox://Kyles-MacBook-Pro.local:8765?fingerprint=\(fingerprint)&secret=\(secret)"
private let numbered = "ox://[fd7a:115c:a1e0::1]:8765?fingerprint=\(fingerprint)&secret=\(secret)"

@Suite struct PairingTests {
    @Test func aCodeHoldsWhereOxdIsItsFingerprintAndTheSecret() throws {
        let pairing = try #require(Pairing(code: named))
        #expect(pairing.endpoint.address == "kyles-macbook-pro.local:8765")
        #expect(base64URL(pairing.fingerprint) == fingerprint)
        #expect(pairing.secret == Data(0..<32))
        #expect(Pairing(code: numbered)?.endpoint == MacEndpoint(host: "fd7a:115c:a1e0::1", port: "8765"))
        #expect(IPhonePairing(code: named).address == "kyles-macbook-pro.local:8765")
        #expect(IPhonePairing(code: nil).address == nil)
    }

    @Test func aCodeHoldingAnythingElseIsRejected() {
        for text in [
            "Room: 204", "tel:911", "100.101.102.103:8765", "https://example.com:8443",
            named.replacing("ox://", with: "https://"),
            named.replacing(":8765", with: ""),
            named.replacing(":8765", with: ":0"),
            named.replacing("&secret=\(secret)", with: ""),
            named.replacing(secret, with: String(secret.dropLast(4))),
            named.replacing(fingerprint, with: "not base64!"),
        ] {
            #expect(Pairing(code: text) == nil, "\(text)")
        }
    }

    @Test func aPairingIsSavedWithTheEndpointTheUserGaveIt() throws {
        var pairing = try #require(Pairing(code: named))
        pairing.endpoint = try #require(MacEndpoint(host: "mac.tail1234.ts.net", port: "9000"))
        let saved = try JSONDecoder().decode(Pairing.self, from: JSONEncoder().encode(pairing))
        #expect(saved == pairing)
        #expect(saved.endpoint.address == "mac.tail1234.ts.net:9000")
    }

    @Test func aPairingKeepsItsIDWhereverItsEndpointPoints() throws {
        let pairing = try #require(Pairing(code: named))
        var moved = pairing
        moved.endpoint = try #require(MacEndpoint(host: "mac.tail1234.ts.net", port: "9000"))
        #expect(moved.id == pairing.id)
        let other = try #require(Pairing(code: named.replacing(fingerprint, with: "A9Zt0Ig1wco_EozOrNHzGslBYwlrIPRFroQoW8CDLXI")))
        #expect(other.id != pairing.id)
        #expect(other.id == "03d66dd08835c1ca3f128cceacd1f31ac94163096b20f445ae84285bc0832d72")
    }

    @Test func acceptsOnlyTheCertificateTheCodeNamed() throws {
        // The fingerprint is the SHA-256 of these bytes.
        let certificate = Data("certificate".utf8)
        let code = named.replacing(fingerprint, with: "A9Zt0Ig1wco_EozOrNHzGslBYwlrIPRFroQoW8CDLXI")
        let pairing = try #require(Pairing(code: code))
        #expect(pairing.accepts(certificate: certificate))
        #expect(!pairing.accepts(certificate: certificate + [0]))
    }

    // The proofs are HMAC-SHA256, keyed with the secret, of the keying
    // material each side's label exports: here, for the secret 0x00...1f and
    // material of 32 0xaa bytes, from Python's hmac.
    @Test func provesTheSecretAndChecksOxdsProof() throws {
        let pairing = try #require(Pairing(code: named))
        let material = Data(repeating: 0xAA, count: 32)
        let proof = "Q5kOFnecTp/TTV4m6kLcOb5BHFgo0CmP7T1aze3pky4="
        let request = try json(String(decoding: pairing.authentication(material), as: UTF8.self))
        #expect(pairing.authentication(material).last == 0x0A)
        #expect(request["method"] as? String == "iphone/authenticate")
        #expect(request["id"] as? Int == 0)
        #expect((request["params"] as? [String: Any])?["proof"] as? String == proof)

        func reply(_ body: String) -> Data { Data(#"{"jsonrpc":"2.0","id":0,\#(body)}"#.utf8) }
        #expect(pairing.admitted(by: reply(#""result":{"proof":"\#(proof)"}"#), material))
        #expect(!pairing.admitted(by: reply(#""result":{"proof":"\#(proof)"}"#), Data(repeating: 0xAB, count: 32)))
        #expect(!pairing.admitted(by: reply(#""result":{"proof":"AAAA"}"#), material))
        #expect(!pairing.admitted(by: reply(#""result":{}"#), material))
        #expect(!pairing.admitted(by: Data(#"{"jsonrpc":"2.0","id":1,"result":{"proof":"\#(proof)"}}"#.utf8), material))
        #expect(!pairing.admitted(by: reply(#""error":{"code":-32000,"message":"not paired"}"#), material))
        #expect(!pairing.admitted(by: Data("HTTP/1.1 400 Bad Request".utf8), material))
    }
}
