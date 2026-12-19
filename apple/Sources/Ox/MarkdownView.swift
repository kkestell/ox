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

extension EnvironmentValues {
    // fileLinks are the file links of the session whose transcript shows the
    // text, nil elsewhere.
    @Entry var fileLinks: FileLinks? = nil
}

// LinkedText is Markdown text with the links linkingFiles keeps for the
// session whose transcript shows it.
struct LinkedText: View {
    @Environment(\.fileLinks) private var links
    let text: AttributedString

    init(_ text: AttributedString) { self.text = text }

    var body: some View { Text(linkingFiles(text, links)) }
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
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                ForEach(Array(rows.enumerated()), id: \.offset) { r, cells in
                    GridRow {
                        ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                            LinkedText(cell).fontWeight(r == 0 ? .semibold : nil)
                        }
                    }
                    if r == 0 { Divider() }
                }
            }
        case .rule:
            Divider()
        }
    }

    private func marker(_ item: ListItem) -> String {
        switch item.marker {
        case .bullet: item.depth % 2 == 0 ? "•" : "◦"
        case .ordinal(let n): "\(n)."
        }
    }
}
