import Foundation

// MarkdownChunk is the blocks of one chunk of Markdown text, parsed once.
public typealias MarkdownChunk = [MarkdownBlock]

public enum MarkdownBlock: Sendable, Equatable {
    case paragraph(AttributedString)
    case heading(Int, AttributedString)
    case list([ListItem])
    case code(String?, String)
    case quote([MarkdownBlock])
    case table(rows: [[AttributedString]])
    case rule
}

// ListItem is one item of a list, flattened: nested lists' items follow their
// parent's item one level deeper.
public struct ListItem: Sendable, Equatable {
    public enum Marker: Sendable, Equatable {
        case bullet
        case ordinal(Int)
    }

    public let marker: Marker
    public let depth: Int
    public let text: AttributedString
}

// MarkdownChunker splits Markdown text into chunks that parse on their own as
// they do within the whole text. A chunk ends at a blank line followed by a
// line that starts a new block at the left margin: one that is not indented,
// not a list item, and not a quote, outside a fenced code block. Text arrives
// in fragments, and a fragment's chunks are known once its lines are complete.
public struct MarkdownChunker: Sendable, Equatable {
    private var chunk = ""
    private var chunkHasText = false
    private var partial = ""
    private var fence: Fence?
    private var afterBlank = false

    public init() {}

    // open is the text not yet closed into a chunk.
    public var open: String { chunk + partial }

    // append adds a fragment and returns the chunks it closed.
    public mutating func append(_ fragment: String) -> [String] {
        partial += fragment
        var closed: [String] = []
        var start = partial.startIndex
        while let newline = partial.utf8[start...].firstIndex(of: 0x0A) {
            let next = partial.utf8.index(after: newline)
            if let done = take(partial[start..<next]) { closed.append(done) }
            start = next
        }
        partial = String(partial[start...])
        return closed
    }

    // finish returns the open text, when it holds any, and empties the chunker.
    public mutating func finish() -> String? {
        let rest = open
        self = MarkdownChunker()
        return rest.allSatisfy(\.isWhitespace) ? nil : rest
    }

    private mutating func take(_ line: Substring) -> String? {
        let blank = line.allSatisfy(\.isWhitespace)
        if let open = fence {
            chunk += line
            if open.isClosed(by: line) { fence = nil }
            return nil
        }
        var closed: String?
        if afterBlank, !blank, chunkHasText, startsBlock(line) {
            closed = chunk
            chunk = ""
            chunkHasText = false
        }
        chunk += line
        chunkHasText = chunkHasText || !blank
        fence = Fence(opening: line)
        afterBlank = blank
        return closed
    }
}

// startsBlock is whether a line starts with a character other than a space or
// a list or quote marker.
private func startsBlock(_ line: Substring) -> Bool {
    guard let first = line.unicodeScalars.first, first != " ", first != "\t" else { return false }
    if "-*+>".unicodeScalars.contains(first) { return false }
    let digits = line.unicodeScalars.prefix { ("0"..."9").contains($0) }
    if !digits.isEmpty, let after = line.unicodeScalars.dropFirst(digits.count).first, after == "." || after == ")" {
        return false
    }
    return true
}

// Fence is an open fenced code block: its marker character and length.
private struct Fence: Sendable, Equatable {
    let marker: Unicode.Scalar
    let count: Int

    // init reads a line that opens a fence: up to three spaces, then three or
    // more backticks or tildes, with no backtick after backticks.
    init?(opening line: Substring) {
        guard let (marker, count, rest) = fenceRun(line) else { return nil }
        if marker == "`", rest.unicodeScalars.contains("`") { return nil }
        self.marker = marker
        self.count = count
    }

    func isClosed(by line: Substring) -> Bool {
        guard let (marker, count, rest) = fenceRun(line) else { return false }
        return marker == self.marker && count >= self.count && rest.allSatisfy(\.isWhitespace)
    }
}

private func fenceRun(_ line: Substring) -> (Unicode.Scalar, Int, Substring)? {
    let scalars = line.unicodeScalars
    let indent = scalars.prefix { $0 == " " }.count
    guard indent <= 3 else { return nil }
    let body = scalars.dropFirst(indent)
    guard let marker = body.first, marker == "`" || marker == "~" else { return nil }
    let count = body.prefix { $0 == marker }.count
    guard count >= 3 else { return nil }
    return (marker, count, Substring(body.dropFirst(count)))
}

// parseMarkdown parses one chunk into blocks. A chunk that is one fenced code
// block becomes code without the parser.
public func parseMarkdown(_ text: String) -> MarkdownChunk {
    if let code = fencedCode(text) { return [code] }
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full)
    guard let parsed = try? AttributedString(markdown: text, options: options) else {
        return [.paragraph(AttributedString(text))]
    }
    let leaves = leavesOf(parsed)
    return blocks(leaves[...], level: 0)
}

// parseMarkdownFile parses a Markdown file. The YAML that it may start with,
// between lines of three dashes, is a block of code.
public func parseMarkdownFile(_ text: String) -> [MarkdownBlock] {
    let lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
    func dashes(_ line: Substring) -> Bool { line.hasPrefix("---") && line.dropFirst(3).allSatisfy(\.isWhitespace) }
    guard dashes(lines[0]), let end = lines.dropFirst().firstIndex(where: dashes), end > 1 else {
        return parseMarkdown(text)
    }
    let rest = lines[(end + 1)...].joined(separator: "\n")
    return [.code("yaml", lines[1..<end].joined(separator: "\n"))] + parseMarkdown(rest)
}

// fencedCode is the code block a chunk holds when the chunk is one fenced
// block, closed or running to the chunk's end.
private func fencedCode(_ text: String) -> MarkdownBlock? {
    var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
    while let last = lines.last, last.allSatisfy(\.isWhitespace) { lines.removeLast() }
    guard let first = lines.first, let fence = Fence(opening: first) else { return nil }
    var body = lines.dropFirst()
    if let close = body.firstIndex(where: fence.isClosed) {
        guard close == body.index(before: body.endIndex) else { return nil }
        body = body.dropLast()
    }
    let info = fenceRun(first)!.2.trimmingCharacters(in: .whitespaces)
    let language = info.split(separator: " ").first.map(String.init)
    return .code(language, body.joined(separator: "\n"))
}

// Leaf is a run of text in one innermost block, with the blocks that contain
// it, outermost first.
private struct Leaf {
    let path: [PresentationIntent.IntentType]
    var text: AttributedString
}

private func leavesOf(_ parsed: AttributedString) -> [Leaf] {
    var leaves: [Leaf] = []
    var current: Int?
    for run in parsed.runs {
        let components = run.presentationIntent?.components ?? []
        // A leaf keeps only the inline styles and links, which linkingFiles
        // filters as the view shows them. Image syntax keeps its alt text.
        var text = AttributedString(String(parsed[run.range].characters))
        text.inlinePresentationIntent = run.inlinePresentationIntent
        text.link = run.link
        if let id = components.first?.identity, id == current {
            leaves[leaves.count - 1].text += text
        } else {
            leaves.append(Leaf(path: capped(components.reversed()), text: text))
            current = components.first?.identity
        }
    }
    return leaves
}

private let maxNesting = 16

// capped keeps a path's first maxNesting blockquotes and first maxNesting
// lists. Deeper quotes flatten into the deepest kept quote, and deeper lists,
// with their items, into the deepest kept item, so building blocks recurses at
// most maxNesting deep.
private func capped(_ path: [PresentationIntent.IntentType]) -> [PresentationIntent.IntentType] {
    var result: [PresentationIntent.IntentType] = []
    var quotes = 0
    var lists = 0
    var droppedList = false
    for component in path {
        let afterDroppedList = droppedList
        droppedList = false
        switch component.kind {
        case .blockQuote:
            quotes += 1
            if quotes > maxNesting { continue }
        case .orderedList, .unorderedList:
            lists += 1
            if lists > maxNesting {
                droppedList = true
                continue
            }
        case .listItem:
            if afterDroppedList { continue }
        default:
            break
        }
        result.append(component)
    }
    return result
}

// blocks builds the blocks of leaves whose paths agree above level.
private func blocks(_ leaves: ArraySlice<Leaf>, level: Int) -> [MarkdownBlock] {
    var result: [MarkdownBlock] = []
    var i = leaves.startIndex
    while i < leaves.endIndex {
        let leaf = leaves[i]
        guard level < leaf.path.count else {
            result.append(.paragraph(leaf.text))
            i += 1
            continue
        }
        let component = leaf.path[level]
        let end = extent(leaves, from: i, level: level)
        switch component.kind {
        case .header(let depth):
            result.append(.heading(depth, leaf.text))
        case .codeBlock(let language):
            result.append(.code(language, trimmingNewline(String(leaf.text.characters))))
        case .thematicBreak:
            result.append(.rule)
        case .blockQuote:
            result.append(.quote(blocks(leaves[i..<end], level: level + 1)))
        case .orderedList, .unorderedList:
            result.append(.list(items(leaves[i..<end], level: level, depth: 0)))
        case .table(let columns):
            result.append(.table(rows: rows(leaves[i..<end], level: level, columns: columns.count)))
        default:
            result.append(.paragraph(leaves[i..<end].map(\.text).joined(separator: "\n")))
        }
        i = end
    }
    return result
}

// extent is the end of the leaves from start that share its block at level.
private func extent(_ leaves: ArraySlice<Leaf>, from start: Int, level: Int) -> Int {
    let id = leaves[start].path[level].identity
    var end = start + 1
    while end < leaves.endIndex, level < leaves[end].path.count, leaves[end].path[level].identity == id {
        end += 1
    }
    return end
}

// items flattens the list at level into its items, each item's own text
// joined, and its nested lists' items after it.
private func items(_ leaves: ArraySlice<Leaf>, level: Int, depth: Int) -> [ListItem] {
    let ordered = if case .orderedList = leaves.first!.path[level].kind { true } else { false }
    var result: [ListItem] = []
    var i = leaves.startIndex
    while i < leaves.endIndex {
        guard level + 1 < leaves[i].path.count else {
            i += 1
            continue
        }
        let end = extent(leaves, from: i, level: level + 1)
        var marker = ListItem.Marker.bullet
        if ordered, case .listItem(let ordinal) = leaves[i].path[level + 1].kind { marker = .ordinal(ordinal) }
        var texts: [AttributedString] = []
        var nested: [ListItem] = []
        var j = i
        while j < end {
            if level + 2 < leaves[j].path.count - 1, isList(leaves[j].path[level + 2].kind) {
                let nestedEnd = extent(leaves, from: j, level: level + 2)
                nested += items(leaves[j..<nestedEnd], level: level + 2, depth: depth + 1)
                j = nestedEnd
            } else {
                texts.append(leaves[j].text)
                j += 1
            }
        }
        result.append(ListItem(marker: marker, depth: depth, text: texts.joined(separator: "\n")))
        result += nested
        i = end
    }
    return result
}

private func isList(_ kind: PresentationIntent.Kind) -> Bool {
    switch kind {
    case .orderedList, .unorderedList: true
    default: false
    }
}

// rows lays a table's cells out by row and column. An empty cell has no run,
// so each cell is placed by its column.
private func rows(_ leaves: ArraySlice<Leaf>, level: Int, columns: Int) -> [[AttributedString]] {
    var result: [[AttributedString]] = []
    var row: Int?
    for leaf in leaves where level + 2 < leaf.path.count {
        if leaf.path[level + 1].identity != row {
            result.append(Array(repeating: AttributedString(), count: columns))
            row = leaf.path[level + 1].identity
        }
        if case .tableCell(let column) = leaf.path[level + 2].kind, column < columns {
            result[result.count - 1][column] += leaf.text
        }
    }
    return result
}

private func trimmingNewline(_ text: String) -> String {
    text.hasSuffix("\n") ? String(text.dropLast()) : text
}

extension Sequence where Element == AttributedString {
    fileprivate func joined(separator: String) -> AttributedString {
        var result = AttributedString()
        for (i, part) in enumerated() {
            if i > 0 { result += AttributedString(separator) }
            result += part
        }
        return result
    }
}
