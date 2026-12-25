import SwiftUI
import UrKit

// ToolRow is a tool call's row: its symbol in its status's color, what the
// call does and to what, and how it went. A row with more to show ends in a
// chevron and opens on a click to its bodies.
struct ToolRow: View {
    let display: ToolDisplay
    let status: ToolCall.Status
    // waiting is whether the call waits for the user's approval.
    var waiting = false
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if display.bodies.isEmpty {
                line.accessibilityElement(children: .combine)
            } else {
                Button {
                    withAnimation(.disclosure(opening: !expanded)) { setExpanded(!expanded) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        line
                        Chevron(open: expanded).foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.disclosure)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    HStack(alignment: .top, spacing: 6) {
                        RowIcon(symbol: display.symbol).hidden()
                        ToolBodies(bodies: display.bodies)
                    }
                }
            }
        }
        .font(.tool)
    }

    private var line: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            ToolStatusIcon(symbol: display.symbol, status: status, waiting: waiting)
            Text(display.verb).fontWeight(.medium).lineLimit(1).layoutPriority(1)
            if !display.subject.isEmpty {
                Text(display.subject)
                    .font(display.isCode ? .toolSummary : .tool)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(display.isCode ? .middle : .tail)
            }
            if !display.note.isEmpty {
                Text(display.note).foregroundStyle(.tertiary).lineLimit(1)
            }
            if !detail.isEmpty {
                Text(detail).foregroundStyle(tint).lineLimit(1)
            }
        }
    }

    private var detail: String {
        if waiting { return "Waiting for approval" }
        return switch status {
        case .running: ""
        case .cancelled: "Cancelled"
        case .failed: display.detail.isEmpty ? "Failed" : display.detail
        case .done: display.detail
        }
    }

    private var tint: AnyShapeStyle {
        if waiting { return AnyShapeStyle(.orange) }
        return status == .failed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)
    }
}

// ToolBodies is what opening a tool call shows, its parts in order.
struct ToolBodies: View {
    let bodies: [ToolDisplay.Body]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(bodies.enumerated()), id: \.offset) { _, part in
                ToolBody(part: part)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // The content shape keeps the selectable text's hit region out of the
        // disclosure header.
        .contentShape(Rectangle())
    }
}

private struct ToolBody: View {
    @Environment(Store.self) private var store
    let part: ToolDisplay.Body

    var body: some View {
        switch part {
        case .code(let text, let language, let first):
            CodeBox {
                HStack(alignment: .top, spacing: 12) {
                    if let first {
                        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).count
                        LineNumbers(numbers: Array(first..<(first + lines - (text.hasSuffix("\n") ? 1 : 0))))
                    }
                    CodeText(code: text.hasSuffix("\n") ? String(text.dropLast()) : text, language: language, font: .smallCode)
                }
            }
        case .diff(let lines):
            DiffBox(hunks: [lines])
        case .matches(let path, let matches):
            VStack(alignment: .leading, spacing: 4) {
                Text(path).font(.smallCode).foregroundStyle(.secondary)
                CodeBox {
                    HStack(alignment: .top, spacing: 12) {
                        LineNumbers(numbers: matches.map(\.line))
                        Text(verbatim: matches.map(\.text).joined(separator: "\n"))
                    }
                }
            }
        case .text(let text):
            CodeBox { Text(verbatim: text).foregroundStyle(.secondary) }
        case .image(let id, let name):
            StoredImageView(id: id, label: name)
        case .markdown(let text):
            MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
        case .page(let url, let title, let text):
            VStack(alignment: .leading, spacing: 4) {
                if let link = webLink(url) {
                    SwiftUI.Link(title, destination: link)
                } else {
                    Text(title)
                }
                LimitedScroll(limit: boxHeight) {
                    Text(verbatim: text).foregroundStyle(.secondary).padding(10)
                }
                .font(.smallCode)
                .codeBackground()
            }
        case .session(let id):
            Button("Open Session") { store.select(id) }
                .disabled(store.listing?.sessions[id] == nil)
        }
    }
}

// LineNumbers are the numbers beside the lines of a box, which selecting the
// lines leaves out.
private struct LineNumbers: View {
    let numbers: [Int]

    var body: some View {
        Text(verbatim: numbers.map(String.init).joined(separator: "\n"))
            .multilineTextAlignment(.trailing)
            .foregroundStyle(.tertiary)
            .textSelection(.disabled)
            .accessibilityHidden(true)
    }
}

// boxHeight is the height a box of text scrolls beyond.
private let boxHeight: CGFloat = 320

// CodeBox is text whose lines scroll sideways rather than wrap, in a box that
// also scrolls down once it is tall.
struct CodeBox<Content: View>: View {
    var limit = boxHeight
    @ViewBuilder let content: () -> Content
    @State private var width: CGFloat = 0
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            content()
                .fixedSize()
                .padding(10)
                .frame(minWidth: width, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .defaultScrollAnchor(.topLeading)
        .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
        .frame(height: min(height, limit))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .font(.smallCode)
        .codeBackground()
    }
}

// DiffBox is a diff's lines, each run of one kind on its color, with a mark
// between hunks. It scrolls once it is tall, unless whole.
struct DiffBox: View {
    let hunks: [[DiffLine]]
    var whole = false
    @State private var width: CGFloat = 0
    @State private var height: CGFloat = 0

    // Run is consecutive lines of one kind, which one Text lays out.
    private struct Run {
        let kind: DiffLine.Kind
        var lines: [DiffLine]
    }

    private func runs(_ lines: [DiffLine]) -> [Run] {
        lines.reduce(into: []) { runs, line in
            if runs.last?.kind == line.kind {
                runs[runs.count - 1].lines.append(line)
            } else {
                runs.append(Run(kind: line.kind, lines: [line]))
            }
        }
    }

    var body: some View {
        let numberWidth = hunks.joined().compactMap(\.number).max().map { String($0).count }
        ScrollView(whole ? .horizontal : [.horizontal, .vertical]) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(hunks.enumerated()), id: \.offset) { index, lines in
                    if index > 0 { Text(verbatim: "⋯").foregroundStyle(.tertiary).padding(.horizontal, 10) }
                    ForEach(Array(runs(lines).enumerated()), id: \.offset) { _, run in
                        let mark = Text(verbatim: run.lines.map { _ in run.kind.mark }.joined(separator: "\n"))
                        HStack(alignment: .top, spacing: 8) {
                            if let numberWidth {
                                // The longest number holds every run's column to
                                // one width.
                                Text(verbatim: String(repeating: "0", count: numberWidth)).hidden()
                                    .overlay(alignment: .topTrailing) {
                                        LineNumbers(numbers: run.lines.compactMap(\.number)).fixedSize()
                                    }
                            }
                            mark.foregroundStyle(.secondary).textSelection(.disabled).accessibilityHidden(true)
                            Text(verbatim: run.lines.map(\.text).joined(separator: "\n"))
                                .foregroundStyle(run.kind == .same ? .secondary : .primary)
                        }
                        .fixedSize()
                        .padding(.horizontal, 10)
                        .frame(minWidth: width, maxWidth: .infinity, alignment: .leading)
                        .background(run.kind.color)
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel(run.kind.spoken)
                    }
                }
            }
            .fixedSize()
            .padding(.vertical, 10)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .defaultScrollAnchor(.topLeading)
        .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
        .frame(height: whole ? height : min(height, boxHeight))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .font(.smallCode)
        .codeBackground()
    }
}

private extension DiffLine.Kind {
    var mark: String {
        switch self {
        case .same: " "
        case .removed: "−"
        case .added: "+"
        }
    }

    var color: Color {
        switch self {
        case .same: .clear
        case .removed: .red.opacity(0.16)
        case .added: .green.opacity(0.18)
        }
    }

    var spoken: String {
        switch self {
        case .same: "Unchanged"
        case .removed: "Removed"
        case .added: "Added"
        }
    }
}

extension View {
    // codeBackground draws the box code and output sit in.
    func codeBackground() -> some View {
        background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
            .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

// LimitedScroll shows its content at its own height up to limit, and
// scrolls it, clipped, beyond that.
struct LimitedScroll<Content: View>: View {
    let limit: CGFloat
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, limit))
        .clipped()
    }
}

// ToolStatusIcon is a spinner while a tool call runs, an error symbol once it
// fails, and otherwise its symbol in its status's color.
struct ToolStatusIcon: View {
    let symbol: String
    let status: ToolCall.Status
    var waiting = false

    var body: some View {
        Group {
            if waiting {
                RowIcon(symbol: symbol).foregroundStyle(.orange)
            } else {
                switch status {
                case .running: RowIcon(symbol: symbol).hidden().overlay { ProgressView().controlSize(spinnerSize) }
                case .done: RowIcon(symbol: symbol).foregroundStyle(.secondary)
                case .failed: RowIcon(symbol: "exclamationmark.triangle.fill").foregroundStyle(.red)
                case .cancelled: RowIcon(symbol: symbol).foregroundStyle(.tertiary)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    // spoken is the status VoiceOver reads for the icon.
    private var spoken: String {
        if waiting { return "Waiting for approval" }
        return switch status {
        case .running: "Running"
        case .done: "Done"
        case .failed: "Failed"
        case .cancelled: "Stopped"
        }
    }

#if os(macOS)
    private let spinnerSize = ControlSize.small
#else
    private let spinnerSize = ControlSize.regular
#endif
}

// RowIcon is the symbol that leads a tool or reasoning row. Every symbol
// takes the box of the widest, so the names beside them line up.
struct RowIcon: View {
    let symbol: String

    var body: some View {
        Image(systemName: "terminal").hidden().overlay { Image(systemName: symbol) }
    }
}
