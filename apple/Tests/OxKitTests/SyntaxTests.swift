import Foundation
import Testing
@testable import OxKit

struct SyntaxTests {
    @Test(arguments: [
        "bash", "c", "cpp", "css", "go", "html", "json", "java", "js", "py", "rb", "rs", "swift", "toml", "tsx",
        "ts", "yaml",
    ])
    func everyGrammarLoadsItsHighlights(name: String) throws {
        let config = try #require(Syntax.configuration(for: name))
        #expect(config.queries[.highlights] != nil)
    }

    @Test func unknownLanguagesHaveNoGrammar() {
        #expect(Syntax.configuration(for: "no-such-language") == nil)
        #expect(Syntax.configuration(forPath: "notes.txt") == nil)
        #expect(Syntax.configuration(forPath: "cmd/oxd/main.go")?.name == "Go")
    }

    @Test func highlightsNameKeywordsFunctionsAndStrings() async throws {
        let code = "func main() {\n\tprintln(\"hi\") // greet\n}\n"
        let config = try #require(Syntax.configuration(for: "go"))
        let names = Dictionary(
            await Syntax.highlights(code, config).map { ((code as NSString).substring(with: $0.range), $0.name) },
            uniquingKeysWith: { _, last in last })
        #expect(names["func"] == "keyword.function" || names["func"] == "keyword")
        #expect(names["main"]?.hasPrefix("function") == true)
        #expect(names["\"hi\""] == "string")
        #expect(names["// greet"] == "comment")
    }

    @Test func typeScriptInheritsJavaScriptHighlights() async throws {
        let code = "const greeting: string = \"hi\";\n"
        let config = try #require(Syntax.configuration(for: "ts"))
        let names = Set(await Syntax.highlights(code, config).map(\.name))
        #expect(names.contains("string"))
        #expect(names.contains { $0.hasPrefix("keyword") })
        #expect(names.contains { $0.hasPrefix("type") })
    }

    @Test func colorsFallBackToTheMostSpecificKnownName() {
        #expect(Syntax.color(for: "function.method.call") == Syntax.color(for: "function"))
        #expect(Syntax.color(for: "keyword.return") == Syntax.color(for: "keyword"))
        #expect(Syntax.color(for: "string.escape") != Syntax.color(for: "string"))
        #expect(Syntax.color(for: "punctuation.delimiter") == nil)
    }
}
