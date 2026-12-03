import OxKit
import SwiftUI

// CodeText shows a code block in a monospaced font, colored for its
// language once tree-sitter parses it off the main actor, and plain until
// then or without a grammar for the language.
struct CodeText: View {
    let code: String
    let language: String?

    @State private var colored: (code: String, text: AttributedString)?

    var body: some View {
        Group {
            if let colored, colored.code == code {
                Text(colored.text)
            } else {
                Text(verbatim: code)
            }
        }
        .font(.body.monospaced())
        .task(id: code) {
            guard let config = language.flatMap(Syntax.configuration(for:)) else { return }
            let highlights = await Syntax.highlights(code, config)
            guard !Task.isCancelled, !highlights.isEmpty else { return }
            var text = AttributedString(code)
            for highlight in highlights {
                guard let color = Syntax.color(for: highlight.name),
                    let range = Range(highlight.range, in: text)
                else { continue }
                text[range].foregroundColor = Color(color)
            }
            colored = (code, text)
        }
    }
}
