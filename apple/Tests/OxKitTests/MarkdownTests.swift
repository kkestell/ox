import Foundation
import Testing
@testable import OxKit

private let samples = [
    "# Title\n\nIntro *text* with `code`.\n\n## Part\n\nMore.\n",
    "1. one\n\n2. two\n\n   still two\n\n3. three\n\nAfter the list.\n",
    "- a\n  - b\n    - c\n- d\n\n* e\n\nend\n",
    "Before.\n\n```swift\nlet a = 1\n\n\nlet b = 2\n```\n\nAfter.\n",
    "| a | b |\n|---|---|\n| 1 | **2** |\n|  | 4 |\n\nText.\n",
    "> quoted\n> - item\n\n>more\n\nplain\n",
    "- a\n\n- b\n\n+ c\n\n> q\n> r\n\nend\n",
]

// chunks feeds fragments to a chunker and returns every chunk, the rest
// included.
private func chunks(_ fragments: [String]) -> [String] {
    var chunker = MarkdownChunker()
    var result = fragments.flatMap { chunker.append($0) }
    if let rest = chunker.finish() { result.append(rest) }
    return result
}

private func split(_ text: String, at offsets: [Int]) -> [String] {
    var fragments: [String] = []
    var start = text.startIndex
    for offset in offsets {
        let end = text.index(text.startIndex, offsetBy: offset)
        fragments.append(String(text[start..<end]))
        start = end
    }
    fragments.append(String(text[start...]))
    return fragments
}

// onSmallStack runs body on a thread with a 512 KB stack, the size of a
// secondary thread's stack on iPhone.
private func onSmallStack<T: Sendable>(_ body: @escaping @Sendable () -> T) async -> T {
    await withCheckedContinuation { continuation in
        let thread = Thread { continuation.resume(returning: body()) }
        thread.stackSize = 512 * 1024
        thread.start()
    }
}

private struct ItemSummary: Sendable, Equatable {
    let depth: Int
    let lines: [String]
}

@Suite struct MarkdownTests {
    @Test(arguments: samples)
    func everySplitYieldsTheSameChunks(text: String) {
        let whole = chunks([text])
        #expect(whole.joined() == text)
        for offset in 0...text.count {
            #expect(chunks(split(text, at: [offset])) == whole, "split at \(offset)")
        }
        #expect(chunks(text.map(String.init)) == whole)
    }

    @Test(arguments: samples)
    func chunksParseAsTheWholeText(text: String) {
        let whole = chunks([text])
        #expect(whole.count > 1)
        #expect(whole.flatMap(parseMarkdown) == parseMarkdown(text))
    }

    @Test func fenceSplitMidMarkerCloses() {
        let fragments = ["Intro.\n\n``", "`\ncode\n\nmore\n``", "`\n\nafter\n"]
        #expect(chunks(fragments) == ["Intro.\n\n", "```\ncode\n\nmore\n```\n\n", "after\n"])
        #expect(parseMarkdown("```\ncode\n\nmore\n```\n\n") == [.code(nil, "code\n\nmore")])
    }

    @Test func blocks() {
        let text = "## Head\n\n1. one\n2. two\n   - nested\n\n> quoted\n\n| a | b |\n|---|---|\n|  | 2 |\n\n---\n"
        #expect(parseMarkdown(text) == [
            .heading(2, AttributedString("Head")),
            .list([
                ListItem(marker: .ordinal(1), depth: 0, text: AttributedString("one")),
                ListItem(marker: .ordinal(2), depth: 0, text: AttributedString("two")),
                ListItem(marker: .bullet, depth: 1, text: AttributedString("nested")),
            ]),
            .quote([.paragraph(AttributedString("quoted"))]),
            .table(rows: [
                [AttributedString("a"), AttributedString("b")],
                [AttributedString(), AttributedString("2")],
            ]),
            .rule,
        ])
    }

    @Test func deepNestingParsesOnASmallStack() async {
        let (quoteDepth, innermost) = await onSmallStack {
            var blocks = parseMarkdown(String(repeating: ">", count: 5000) + " x\n")
            var depth = 0
            while blocks.count == 1, case .quote(let inner) = blocks[0] {
                depth += 1
                blocks = inner
            }
            return (depth, blocks)
        }
        #expect(quoteDepth == 16)
        #expect(innermost == [.paragraph(AttributedString("x"))])

        let items = await onSmallStack { () -> [ItemSummary]? in
            let text = (0..<3000).map { String(repeating: "  ", count: $0) + "- x" }.joined(separator: "\n")
            let blocks = parseMarkdown(text)
            guard blocks.count == 1, case .list(let items) = blocks[0] else { return nil }
            return items.map {
                ItemSummary(depth: $0.depth, lines: String($0.text.characters).components(separatedBy: "\n"))
            }
        }
        #expect(items == (0..<16).map { ItemSummary(depth: $0, lines: Array(repeating: "x", count: $0 == 15 ? 2985 : 1)) })
    }

    @Test func onlyWebAndMailLinksStayLinks() throws {
        let blocks = parseMarkdown("[x](javascript:alert(1)) [y](https://example.com) [z](mailto:a@b.c)")
        guard case .paragraph(let text) = try #require(blocks.first) else {
            Issue.record("parsed as \(blocks)")
            return
        }
        let shown = linkingFiles(text, [:])
        let links = shown.runs.map { (String(shown[$0.range].characters), $0.link?.absoluteString) }
        #expect(links.map(\.0).joined() == "x y z")
        #expect(links.compactMap(\.1) == ["https://example.com", "mailto:a@b.c"])
    }

    @Test func aFoundFileIsLinkedWhereItIsNamed() throws {
        let blocks = parseMarkdown(
            "`src/a.ts:3-5`, [the `plan`](plan.md#two), `gone.ts`, [gone](gone.ts) and [`src/a.ts`](https://a.com)")
        guard case .paragraph(let text) = try #require(blocks.first) else {
            Issue.record("parsed as \(blocks)")
            return
        }
        #expect(pathsNamed(in: text) == ["src/a.ts", "plan.md", "gone.ts", "gone.ts"])
        let shown = linkingFiles(text, ["src/a.ts": "/w/src/a.ts", "plan.md": "/w/plan.md"])
        let links = shown.runs.compactMap { run in
            run.link.map { "\(String(shown[run.range].characters)) \($0.absoluteString)" }
        }
        #expect(links == [
            "src/a.ts:3-5 file:///w/src/a.ts#L3-L5", "the plan file:///w/plan.md", "src/a.ts https://a.com",
        ])
    }

    @Test(arguments: ["\n", "\r\n"]) func theYAMLAFileStartsWithIsCode(newline: String) {
        let file = ["---", "name: ox", "", "tools: read", "---", "# Title"].joined(separator: newline)
        #expect(parseMarkdownFile(file) == [.code("yaml", "name: ox\n\ntools: read")] + parseMarkdown("# Title"))
        for text in ["", "---", "---\n\nOne", "One\n\n---\n\nTwo\n\n---\n"] {
            #expect(parseMarkdownFile(text) == parseMarkdown(text), "\(text)")
        }
    }

    @Test func rawHTMLAndImagesStayText() throws {
        let blocks = parseMarkdown("a <b>bold</b> ![alt](https://example.com/i.png)")
        guard case .paragraph(let text) = try #require(blocks.first) else {
            Issue.record("parsed as \(blocks)")
            return
        }
        #expect(String(text.characters) == "a <b>bold</b> alt")
        #expect(text.runs.allSatisfy { $0.imageURL == nil })
    }
}
