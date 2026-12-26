import Testing
@testable import UrKit

@Suite struct DrawablePartsTests {
    @Test(arguments: ["", "one", "one\ntwo\n", "\n\n"])
    func ordinaryTextIsOnePart(_ text: String) {
        #expect(drawableParts(text) == [text[...]])
    }

    // Of 500 characters by 300 lines, a single Text draws nothing.
    @Test(arguments: ["\n", "\r\n"])
    func largeTextIsCutBetweenItsLines(_ end: String) {
        let wide = String(repeating: "x", count: 500)
        let text = (0..<300).map { $0 % 3 == 0 ? "" : wide }.joined(separator: end)
        let parts = drawableParts(text)
        #expect(parts.count > 1)
        #expect(parts.allSatisfy { lineCount($0) * 500 <= 40_000 })
        #expect(parts.joined(separator: end) == text)
        #expect(parts.map { lineCount($0) }.reduce(0, +) == 300)
    }

    @Test func aLineIsNeverCut() {
        let long = String(repeating: "x", count: 100_000)
        #expect(drawableParts("a\n\(long)\nb") == ["a", long[...], "b"])
    }
}
