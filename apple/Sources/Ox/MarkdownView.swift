import OxKit
import SwiftUI

struct MarkdownView: View {
    let blocks: [MarkdownBlock]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(blocks.indices, id: \.self) { i in
                BlockView(block: blocks[i])
            }
        }
    }
}

// LinkedText is Markdown text with only the links that open in a browser, in a
// mail app or, where an agent wrote it, as a file.
struct LinkedText: View {
    let text: AttributedString

    @Environment(\.foundWords) private var foundWords
    @NamedFiles private var files

    init(_ text: AttributedString) { self.text = text }

    var body: some View {
        Text(linkingFiles(text, files).highlighting(foundWords)).findingFiles(pathsNamed(in: text))
    }
}

extension EnvironmentValues {
    // foundWords are what a search found in the row, which it highlights.
    @Entry var foundWords: [String] = []
}

extension AttributedString {
    // highlighting is the text with words highlighted wherever they are in it.
    func highlighting(_ words: [String]) -> AttributedString {
        marking(words) {
            $0.backgroundColor = Color(red: 1, green: 214 / 255, blue: 10 / 255)
            $0.foregroundColor = .black
        }
    }

    // marking is the text with mark made on words wherever they are in it.
    func marking(_ words: [String], _ mark: (inout AttributeContainer) -> Void) -> AttributedString {
        guard !words.isEmpty else { return self }
        var (marked, marks) = (self, AttributeContainer())
        mark(&marks)
        for place in places(of: words, in: String(characters)) {
            if let range = Range(place, in: marked) { marked[range].mergeAttributes(marks) }
        }
        return marked
    }
}

struct BlockView: View {
    let block: MarkdownBlock

    var body: some View {
        switch block {
        case .paragraph(let text):
            LinkedText(text)
        case .heading(let level, let text):
            LinkedText(text).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                .accessibilityAddTraits(.isHeader)
                .accessibilityHeading(level == 1 ? .h1 : level == 2 ? .h2 : .h3)
        case .list(let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(items.indices, id: \.self) { i in
                    let item = items[i]
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(marker(item)).monospacedDigit().foregroundStyle(.secondary)
                        LinkedText(item.text)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                }
            }
        case .code(let language, let code):
            ScrollView(.horizontal) {
                CodeText(code: code, language: language).padding(10)
            }
            .background(.fill.quaternary, in: RoundedRectangle(cornerRadius: 6))
        case .quote(let blocks):
            HStack(spacing: 10) {
                Rectangle().fill(.tertiary).frame(width: 3)
                MarkdownView(blocks: blocks).foregroundStyle(.secondary)
            }
        case .table(let rows):
            ViewThatFits(in: .horizontal) {
                table(rows)
                ScrollView(.horizontal) { table(rows) }
            }
        case .rule:
            Divider()
        }
    }

    private func table(_ rows: [[AttributedString]]) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
            ForEach(Array(rows.enumerated()), id: \.offset) { r, cells in
                GridRow {
                    ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                        CellLayout { LinkedText(cell).fontWeight(r == 0 ? .semibold : nil) }
                    }
                }
                if r == 0 { Divider() }
            }
        }
    }

    private func marker(_ item: ListItem) -> String {
        switch item.marker {
        case .bullet: item.depth % 2 == 0 ? "•" : "◦"
        case .ordinal(let n): "\(n)."
        }
    }
}

// CellLayout sizes a table's cell, whose text wraps but no narrower than a few
// words. That is also its ideal width, by which a table of too many columns to
// fit is known to need scrolling.
private struct CellLayout: Layout {
    private let narrowest: CGFloat = 120

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews[0].sizeThatFits(ProposedViewSize(width: max(proposal.width ?? 0, narrowest), height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}
