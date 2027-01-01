import SwiftUI
import OxKit

// DisclosureRow is a row of the transcript with more to show: a chevron, then
// its header, which a click opens to its content. One with nothing to open
// leaves the chevron's place empty, so that headers line up.
struct DisclosureRow<Header: View, Content: View>: View {
    let opens: Bool
    let expanded: Bool
    let setExpanded: (Bool) -> Void
    // indented is whether the content lines up with the text after the
    // header's icon, rather than taking the row's whole width.
    var indented = true
    @ViewBuilder let header: Header
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if opens {
                Button {
                    withAnimation(.disclosure(opening: !expanded)) { setExpanded(!expanded) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Chevron(open: expanded).foregroundStyle(.secondary)
                        header
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.disclosure)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Chevron(open: false).hidden()
                    header
                }
                .accessibilityElement(children: .combine)
            }
            if expanded && opens {
                HStack(alignment: .top, spacing: 6) {
                    if indented {
                        Chevron(open: false).hidden()
                        RowIcon(symbol: "terminal").hidden()
                    }
                    content()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // The content shape keeps the selectable text's hit
                        // region out of the header.
                        .contentShape(Rectangle())
                }
            }
        }
    }
}

#if os(macOS)
private let placeColor = Color(.tertiaryLabelColor)
#else
private let placeColor = Color(.tertiaryLabel)
#endif

// ToolRow is a tool call's row: its symbol, then what the call does and to
// what, and how it went. A row with more to show opens to its bodies.
struct ToolRow: View {
    let display: ToolDisplay
    let status: ToolCall.Status
    // waiting is whether the call waits for the user's approval.
    var waiting = false
    let expanded: Bool
    let setExpanded: (Bool) -> Void
    @NamedFiles private var files
    @State private var hovering = false

    var body: some View {
        DisclosureRow(
            opens: !display.bodies.isEmpty, expanded: expanded, setExpanded: setExpanded, indented: false
        ) {
            ToolStatusIcon(symbol: display.symbol, status: status, waiting: waiting)
            line.tint(.secondary).onHover { hovering = $0 }
        } content: {
            ToolBodies(bodies: display.bodies)
        }
        .font(.tool)
        // The call may have made the file, so look again at its end.
        .findingFiles([display.isFile ? display.subject : display.place].filter { !$0.isEmpty }, at: status)
    }

    // linked is path, and a link if it names a file, which looks like one only
    // under the pointer.
    private func linked(_ path: String) -> AttributedString {
        var path = filePath(path, files)
        if hovering, path.link != nil { path.underlineStyle = .single }
        return path
    }

    // line is one text, so that it wraps as one.
    private var line: Text {
        var line = Text(display.verb).fontWeight(.medium)
        if !display.subject.isEmpty {
            let subject = display.isFile ? linked(display.subject) : AttributedString(display.subject)
            let named = Text(subject).font(display.isCode ? .toolSummary : .tool).foregroundStyle(.secondary)
            line = Text("\(line) \(named)")
        }
        if !display.place.isEmpty {
            var place = linked(display.place)
            // A link takes its color from here, not from the style of the text.
            place.foregroundColor = placeColor
            let whole = AttributedString("in ") + place + AttributedString(display.note.isEmpty ? "" : ",")
            line = Text("\(line) \(Text(whole).foregroundStyle(.tertiary))")
        }
        if !display.note.isEmpty { line = Text("\(line) \(Text(display.note).foregroundStyle(.tertiary))") }
        if !detail.isEmpty { line = Text("\(line) \(Text(detail).foregroundStyle(tint))") }
        return line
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
        if waiting { return AnyShapeStyle(AdaptiveColor.accent) }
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
            let code = text.hasSuffix("\n") ? String(text.dropLast()) : text
            CodeBox {
                HStack(alignment: .top, spacing: 12) {
                    if let first {
                        LineNumbers(numbers: Array(first..<(first + lineCount(code))), beside: code)
                    }
                    CodeText(code: code, language: language, font: .smallCode)
                }
            }
        case .diff(let lines):
            DiffBox(hunks: [lines])
        case .matches(let path, let matches):
            VStack(alignment: .leading, spacing: 4) {
                FilePaths(paths: [path]).font(.smallCode)
                let text = matches.map(\.text).joined(separator: "\n")
                CodeBox {
                    HStack(alignment: .top, spacing: 12) {
                        LineNumbers(numbers: matches.map(\.line), beside: text)
                        PlainText(text: text)
                    }
                }
            }
        case .text(let text):
            CodeBox { PlainText(text: text).foregroundStyle(.secondary) }
        case .files(let paths):
            CodeBox { FilePaths(paths: paths) }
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

// LineNumbers are the numbers beside the lines of a box.
private struct LineNumbers: View {
    let numbers: [Int]
    let beside: String

    var body: some View {
        Gutter(labels: numbers.map(String.init), beside: beside).foregroundStyle(.tertiary)
    }
}

// Gutter is a label beside each line of a text, which selecting the lines
// leaves out. It is in the same parts as the text, so the two stay level.
private struct Gutter: View {
    let labels: [String]
    let beside: String

    var body: some View {
        Stacked(alignment: .trailing, texts: texts)
            .multilineTextAlignment(.trailing)
            .textSelection(.disabled)
            .accessibilityHidden(true)
    }

    private var texts: [Text] {
        var rest = labels[...]
        return drawableParts(beside).map { part in
            let count = lineCount(part)
            defer { rest = rest.dropFirst(count) }
            return Text(verbatim: rest.prefix(count).joined(separator: "\n"))
        }
    }
}

// boxHeight is the height a box of text scrolls beyond.
private let boxHeight: CGFloat = 320

// CodeBox is text whose lines scroll sideways, unless it wraps them, in a box
// that also scrolls down once it is tall.
struct CodeBox<Content: View>: View {
    var limit = boxHeight
    var wraps = false
    @ViewBuilder let content: () -> Content
    @State private var width: CGFloat = 0
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView(wraps ? .vertical : [.horizontal, .vertical]) {
            content()
                .fixedSize(horizontal: !wraps, vertical: true)
                .padding(10)
                .frame(minWidth: wraps ? nil : width, maxWidth: wraps ? .infinity : nil, alignment: .leading)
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

    // Run is consecutive lines of one kind.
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
                        let text = run.lines.map(\.text).joined(separator: "\n")
                        HStack(alignment: .top, spacing: 8) {
                            if let numberWidth {
                                // The longest number holds every run's column to
                                // one width.
                                Text(verbatim: String(repeating: "0", count: numberWidth)).hidden()
                                    .overlay(alignment: .topTrailing) {
                                        LineNumbers(numbers: run.lines.compactMap(\.number), beside: text).fixedSize()
                                    }
                            }
                            Gutter(labels: run.lines.map { _ in run.kind.mark }, beside: text)
                                .foregroundStyle(.secondary)
                            PlainText(text: text)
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

// ToolStatusIcon is a spinner while a tool call runs, an alert while it waits
// for approval, and otherwise its symbol.
struct ToolStatusIcon: View {
    let symbol: String
    let status: ToolCall.Status
    var waiting = false
    // marksFailure is whether the symbol alone tells that it failed.
    var marksFailure = false

    var body: some View {
        Group {
            if waiting {
                RowIcon(symbol: "exclamationmark.circle").foregroundStyle(AdaptiveColor.accent)
            } else {
                switch status {
                case .running: RowIcon(symbol: symbol).hidden().overlay { ProgressView().controlSize(spinnerSize) }
                case .failed where marksFailure: RowIcon(symbol: symbol).foregroundStyle(.red)
                case .done, .failed: RowIcon(symbol: symbol).foregroundStyle(.secondary)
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

// RowIcon is the symbol that leads a row. Every symbol
// takes the box of the widest, so the names beside them line up.
struct RowIcon: View {
    let symbol: String

    var body: some View {
        Image(systemName: "terminal").hidden().overlay { Image(systemName: symbol) }
    }
}
