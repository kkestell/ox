import OxKit
import SwiftUI

// CodeText shows a code block in a monospaced font, colored for its
// language once tree-sitter parses it off the main actor, and plain until
// then or without a grammar for the language.
struct CodeText: View {
    let code: String
    let language: String?
    var font = Font.code

    @Environment(\.foundWords) private var foundWords
    @State private var colored: (code: String, parts: [AttributedString])?

    var body: some View {
        // Keep the selectable Texts' identity as the code switches between
        // plain and highlighted content, rather than replacing a view branch.
        let texts = if let colored, colored.code == code {
            colored.parts.map { Text($0.highlighting(foundWords)) }
        } else {
            plainTexts(code, highlighting: foundWords)
        }
        DrawnNearby { Stacked(texts: texts).font(font) }
            .task(id: code) {
                guard let parts = await highlightedParts(code, language: language), !Task.isCancelled else { return }
                colored = (code, parts)
            }
    }
}

// DrawnNearby draws its content only near what the scroll view it is in shows,
// and otherwise just keeps its place. SwiftUI holds the picture of all it has
// drawn, on screen or not, which for the code of a long session is over 1 GB.
private struct DrawnNearby<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var drawn = false

    var body: some View {
        content.hidden()
            .overlay { if drawn { content } }
            .onGeometryChange(for: Distance.self) { proxy in
                guard let shown = proxy.bounds(of: .scrollView(axis: .vertical)) else { return .near }
                let away = max(shown.minY - proxy.size.height, -shown.maxY)
                return away < shown.height ? .near : away < 3 * shown.height ? .between : .far
            } action: { distance in
                if distance != .between { drawn = distance == .near }
            }
    }
}

// Distance is how far content is from what its scroll view shows. Between near
// and far, content stays as it is, so scrolling back and forth doesn't draw it
// anew each time.
private enum Distance { case near, between, far }

// PlainText is text as it is, however large.
struct PlainText: View {
    let text: String
    @Environment(\.foundWords) private var foundWords

    var body: some View { Stacked(texts: plainTexts(text, highlighting: foundWords)) }
}

// plainTexts are the drawableParts of text as it is, with words highlighted.
private func plainTexts(_ text: String, highlighting words: [String]) -> [Text] {
    drawableParts(text).map { Text(AttributedString(String($0)).highlighting(words)) }
}

// Stacked sets the parts of one text under each other, as if they were one.
struct Stacked: View {
    var alignment = HorizontalAlignment.leading
    let texts: [Text]

    var body: some View {
        VStack(alignment: alignment, spacing: 0) {
            ForEach(texts.indices, id: \.self) { texts[$0] }
        }
    }
}

// highlightedParts are the drawableParts of code, colored.
@concurrent
private func highlightedParts(_ code: String, language: String?) async -> [AttributedString]? {
    guard let config = language.flatMap(Syntax.configuration(for:)) else { return nil }
    let highlights = await Syntax.highlights(code, config)
    guard !Task.isCancelled, !highlights.isEmpty else { return nil }
    var text = AttributedString(code)
    for highlight in highlights {
        guard let color = Syntax.color(for: highlight.name),
            let range = Range(highlight.range, in: text)
        else { continue }
        text[range].foregroundColor = Color(color)
    }
    return drawableParts(code).compactMap { part in
        Range(part.startIndex..<part.endIndex, in: text).map { AttributedString(text[$0]) }
    }
}

// The code styles set code at the same size on both platforms: 13 points for
// code blocks and files, and 12 for shell commands and their output, at the
// default text size. The iPhone's text styles run larger than the Mac's.
extension Font {
#if os(iOS)
    static let code = Font.footnote.monospaced()
    static let smallCode = Font.caption.monospaced()
    static let tool = Font.subheadline
    static let toolSummary = Font.footnote.monospaced()
#else
    static let code = Font.body.monospaced()
    static let smallCode = Font.callout.monospaced()
    static let tool = Font.callout
    static let toolSummary = Font.subheadline.monospaced()
#endif
}
