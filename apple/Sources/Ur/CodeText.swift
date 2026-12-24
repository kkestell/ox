import UrKit
import SwiftUI

// CodeText shows a code block in a monospaced font, colored for its
// language once tree-sitter parses it off the main actor, and plain until
// then or without a grammar for the language.
struct CodeText: View {
    let code: String
    let language: String?
    var font = Font.code

    @State private var colored: (code: String, text: AttributedString)?

    var body: some View {
        // Keep the selectable Text's identity as the code switches between
        // plain and highlighted content, rather than replacing a view branch.
        let text = if let colored, colored.code == code {
            Text(colored.text)
        } else {
            Text(verbatim: code)
        }
        text.font(font)
            .task(id: code) {
                guard let text = await highlightedText(code, language: language), !Task.isCancelled else { return }
                colored = (code, text)
            }
    }
}

@concurrent
private func highlightedText(_ code: String, language: String?) async -> AttributedString? {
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
    return text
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
