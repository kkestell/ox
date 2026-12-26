/// The characters a part's lines take up, at the longest line's width, at most. SwiftUI draws a `Text`
/// as one picture, and draws nothing at all when the picture is too large: on iPhone, 300 lines of 500
/// characters are.
private let drawableArea = 40_000

/// `text`, whose lines don't wrap, cut between lines into parts that a `Text` each can draw. There is
/// always one, and text of an ordinary size is one.
public func drawableParts(_ text: String) -> [Substring] {
    var parts: [Substring] = []
    var start = text.startIndex
    var end = start
    var count = 0
    var widest = 0
    for line in text.split(omittingEmptySubsequences: false, whereSeparator: isLineEnd) {
        let width = max(widest, line.utf8.count)
        if count > 0, width * (count + 1) > drawableArea {
            parts.append(text[start..<end])
            (start, count, widest) = (line.startIndex, 1, line.utf8.count)
        } else {
            (count, widest) = (count + 1, width)
        }
        end = line.endIndex
    }
    return parts + [text[start..<end]]
}

/// How many lines `text` shows.
public func lineCount(_ text: some StringProtocol) -> Int { text.count(where: isLineEnd) + 1 }

/// A line of a Windows file ends in one character, too.
private func isLineEnd(_ character: Character) -> Bool { character == "\n" || character == "\r\n" }
