import Testing
import Vision
@testable import OxKit

@Suite struct QRCodeTests {
    @Test func aCodeDecodesToItsText() async throws {
        let text = "100.101.102.103:8765"
        let image = try #require(qrCode(text))
        var request = DetectBarcodesRequest()
        request.symbologies = [.qr]
        let found = try await request.perform(on: image)
        #expect(found.compactMap(\.payloadString) == [text])
    }
}
