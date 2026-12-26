import UrKit
import SwiftUI

// CodeText shows a code block in a monospaced font, colored for its
// language once tree-sitter parses it off the main actor, and plain until
// then or without a grammar for the language.
struct CodeText: View {
    let code: String
    let language: String?
    var font = Font.code

    @State private var colored: (code: String, parts: [AttributedString])?

    var body: some View {
        // Keep the selectable Texts' identity as the code switches between
        // plain and highlighted content, rather than replacing a view branch.
        let texts = if let colored, colored.code == code {
            colored.parts.map { Text($0) }
        } else {
            drawableParts(code).map { Text(verbatim: String($0)) }
        }
        Stacked(texts: texts).font(font)
            .task(id: code) {
                guard let parts = await highlightedParts(code, language: language), !Task.isCancelled else { return }
                colored = (code, parts)
            }
    }
}

// PlainText is text as it is, however large.
struct PlainText: View {
    let text: String

    var body: some View { Stacked(texts: drawableParts(text).map { Text(verbatim: String($0)) }) }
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
