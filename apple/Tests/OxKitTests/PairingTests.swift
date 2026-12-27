import Foundation
import Testing
@testable import OxKit

// Codes as oxd makes them, for a computer's local name and for an IPv6 address.
private let fingerprint = "t6i35GHzzJBJwwMP1a_nX3yZUtj03uJ5SuBDnSKcdrw"
private let secret = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
private let named = "ox://Studio-Mac.local:8765?fingerprint=\(fingerprint)&secret=\(secret)"
private let numbered = "ox://[fd7a:115c:a1e0::1]:8765?fingerprint=\(fingerprint)&secret=\(secret)"

@Suite struct PairingTests {
    @Test func aCodeHoldsWhereOxdIsItsFingerprintAndTheSecret() throws {
        let pairing = try #require(Pairing(code: named))
        #expect(pairing.host == "Studio-Mac.local")
        #expect(pairing.port == 8765)
        #expect(Pairing(code: numbered)?.host == "fd7a:115c:a1e0::1")
        #expect(DevicePairing(code: named).address == "Studio-Mac.local:8765")
        #expect(DevicePairing(code: nil).address == nil)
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

    @Test func aPairingMovesToTheAddressTheUserGivesAndKeepsItsID() throws {
        let pairing = try #require(Pairing(code: named))
        let moved = try #require(pairing.moved(host: " mac.tail1234.ts.net ", port: "9000 "))
        #expect(moved.host == "mac.tail1234.ts.net")
        #expect(moved.port == 9000)
        #expect(try JSONDecoder().decode(Pairing.self, from: JSONEncoder().encode(moved)) == moved)
        #expect(moved.id == pairing.id)
        #expect(pairing.label == "Studio-Mac")
        #expect(moved.label == "mac")
        #expect(Pairing(code: numbered)?.label == "fd7a:115c:a1e0::1")
        #expect(pairing.moved(host: "100.101.102.103", port: "1")?.label == "100.101.102.103")
        #expect(moved.named("Studio ").label == "Studio")
        for (host, port) in [("", "9000"), ("mac", ""), ("mac", "0"), ("mac", "70000")] {
            #expect(pairing.moved(host: host, port: port) == nil)
        }
        let other = try #require(Pairing(code: named.replacing(fingerprint, with: "A9Zt0Ig1wco_EozOrNHzGslBYwlrIPRFroQoW8CDLXI")))
        #expect(other.id != pairing.id)
        #expect(other.id == "03d66dd08835c1ca3f128cceacd1f31ac94163096b20f445ae84285bc0832d72")
    }

    // The Keychain has pairings from before they could have a name.
    @Test func aPairingSavedWithoutANameLoads() throws {
        let standard = { (text: String) in text.replacing("-", with: "+").replacing("_", with: "/") + "=" }
        let saved = #"{"host":"Studio-Mac.local","port":8765,"fingerprint":"\#(standard(fingerprint))","secret":"\#(standard(secret))"}"#
        #expect(try JSONDecoder().decode(Pairing.self, from: Data(saved.utf8)) == Pairing(code: named))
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
        let line = pairing.authentication(material)
        #expect(line.last == 0x0A)
        #expect(try json(String(decoding: line, as: UTF8.self)) as? [String: String] == ["proof": proof])

        #expect(pairing.admitted(by: Data(#"{"proof":"\#(proof)"}"#.utf8), material))
        #expect(!pairing.admitted(by: Data(#"{"proof":"\#(proof)"}"#.utf8), Data(repeating: 0xAB, count: 32)))
        for line in [#"{"proof":"AAAA"}"#, "{}", "HTTP/1.1 400 Bad Request"] {
            #expect(!pairing.admitted(by: Data(line.utf8), material), "\(line)")
        }
    }
}
