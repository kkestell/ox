import OxKit
import SwiftUI

// MarkdownView renders a chunk's blocks.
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

struct BlockView: View {
    let block: MarkdownBlock

    var body: some View {
        switch block {
        case .paragraph(let text):
            Text(text)
        case .heading(let level, let text):
            Text(text).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                .accessibilityAddTraits(.isHeader)
                .accessibilityHeading(level == 1 ? .h1 : level == 2 ? .h2 : .h3)
        case .list(let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(items.indices, id: \.self) { i in
                    let item = items[i]
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(marker(item)).monospacedDigit().foregroundStyle(.secondary)
                        Text(item.text)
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
                ForEach(rows.indices, id: \.self) { r in
                    GridRow {
                        ForEach(rows[r].indices, id: \.self) { c in
                            Text(rows[r][c]).fontWeight(r == 0 ? .semibold : nil)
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
