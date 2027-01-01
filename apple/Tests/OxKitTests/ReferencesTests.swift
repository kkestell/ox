import Foundation
import Testing
@testable import OxKit

@Suite struct ReferencesTests {
    @Test func codeRefersToAFileIfItHasAFolderAnExtensionOrLines() {
        #expect(referenceInCode("src/a.ts") == Reference(path: "src/a.ts", lines: nil))
        let named = [
            ("a.ts:28", "a.ts", 28, 28), ("a.ts:28:5", "a.ts", 28, 28), ("src/a.ts:28–40", "src/a.ts", 28, 40),
            ("~/a.ts:28-40", "~/a.ts", 28, 40), ("app/[id]/a.ts#L28-L40", "app/[id]/a.ts", 28, 40),
            ("Makefile:9-3", "Makefile", 9, 9), ("a.ts:28–40,52–60", "a.ts", 28, 40),
            ("a.ts:28, 52-60, 71", "a.ts", 28, 28),
        ]
        for (text, path, first, last) in named {
            #expect(referenceInCode(text) == Reference(path: path, lines: Lines(first: first, last: last)), "\(text)")
        }
        for text in ["main", "src/", "v1.2", "a b.ts", "f(x.y)", "std::fs", "", "https://a.com/b.ts", "git@a.com:b/c.git"] {
            #expect(referenceInCode(text) == nil, "\(text)")
        }
    }

    @Test func aLinkRefersToAFileWithoutTheSectionItNames() {
        func named(_ link: String) -> Reference { referenceInLink(URL(string: link)!) }
        #expect(named("docs/a%20b.md#part-1") == Reference(path: "docs/a b.md", lines: nil))
        #expect(named("a.rs#L3") == Reference(path: "a.rs", lines: Lines(first: 3, last: 3)))
        // All before the colon reads as the scheme of a URL.
        #expect(named("a.rs:3") == Reference(path: "a.rs", lines: Lines(first: 3, last: 3)))
    }

    @Test func aLinkLeadsBackToItsFileAndLines() {
        for lines in [nil, Lines(first: 3, last: 12)] {
            let path = "/work/a b/100%/c#d?.ts"
            #expect(linkedFile(fileLink(path, lines)) == Reference(path: path, lines: lines))
        }
        #expect(linkedFile(URL(string: "https://a.com/b")!) == nil)
    }

    @Test func linesAreAPartOfTheirText() {
        func text(_ first: Int, _ last: Int, of text: String) -> String? {
            Lines(first: first, last: last).range(in: text).map { (text as NSString).substring(with: $0) }
        }
        #expect(text(1, 1, of: "é👍\nb\nc\n") == "é👍\n")
        #expect(text(2, 3, of: "é👍\nb\nc\n") == "b\nc\n")
        #expect(text(2, 9, of: "a\r\nb\r\nc") == "b\r\nc")
        #expect(text(3, 3, of: "a\nb") == nil)
    }
}
