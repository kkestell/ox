import Foundation
import Synchronization
import SwiftTreeSitter
import TreeSitterBash
import TreeSitterC
import TreeSitterCPP
import TreeSitterCSS
import TreeSitterGo
import TreeSitterHTML
import TreeSitterJSON
import TreeSitterJava
import TreeSitterJavaScript
import TreeSitterPython
import TreeSitterRuby
import TreeSitterRust
import TreeSitterSwift
import TreeSitterTOML
import TreeSitterTSX
import TreeSitterTypeScript
import TreeSitterYAML

#if os(macOS)
import AppKit
public typealias SyntaxColor = NSColor
#else
import UIKit
public typealias SyntaxColor = UIColor
#endif

// Syntax highlights code with tree-sitter grammars and GitHub's colors.
public enum Syntax {
    // configuration is the tree-sitter language for a code fence's language
    // or a file's extension or name, or nil when Ox has no grammar for it.
    public static func configuration(for name: String) -> LanguageConfiguration? {
        guard let grammar = grammars[name.lowercased()] else { return nil }
        return loaded.withLock { cache in
            if let config = cache[grammar.name] { return config }
            let config = try? grammar.load()
            cache[grammar.name] = config
            return config
        }
    }

    // configuration is the tree-sitter language for a file at path, by its
    // extension or, without one, its name.
    public static func configuration(forPath path: String) -> LanguageConfiguration? {
        let url = URL(filePath: path)
        return configuration(for: url.pathExtension.isEmpty ? url.lastPathComponent : url.pathExtension)
    }

    // highlights are the named ranges of code, in UTF-16 offsets, parsed off
    // the caller's actor.
    @concurrent
    public static func highlights(_ code: String, _ config: LanguageConfiguration) async -> [NamedRange] {
        guard let query = config.queries[.highlights] else { return [] }
        let parser = Parser()
        guard (try? parser.setLanguage(config.language)) != nil, let tree = parser.parse(code) else { return [] }
        return query.execute(in: tree).resolve(with: .init(string: code)).highlights()
    }

    // color is GitHub's color for a highlight name, matching its most
    // specific known prefix: function.method.call falls back to
    // function.method, then function.
    public static func color(for name: String) -> SyntaxColor? {
        var name = Substring(name)
        while true {
            if let color = colors[String(name)] { return color }
            guard let dot = name.lastIndex(of: ".") else { return nil }
            name = name[..<dot]
        }
    }

    private static let loaded = Mutex<[String: LanguageConfiguration?]>([:])
}

// Grammar is a tree-sitter language and the query files, by bundle, that
// together make its highlights query, an inherited language's first.
private struct Grammar: Sendable {
    let name: String
    let language: @Sendable () -> OpaquePointer
    let queries: [(bundle: String, file: String)]

    init(
        _ name: String, _ language: @escaping @Sendable () -> OpaquePointer,
        queries: [(bundle: String, file: String)]? = nil
    ) {
        self.name = name
        self.language = language
        self.queries = queries ?? [(bundle(name), "highlights.scm")]
    }

    func load() throws -> LanguageConfiguration {
        let language = Language(language())
        var source = ""
        for (bundle, file) in queries {
            guard let url = queriesDirectory(bundle)?.appending(path: file) else { throw CocoaError(.fileNoSuchFile) }
            source += try String(contentsOf: url, encoding: .utf8) + "\n"
        }
        let query = try Query(language: language, data: Data(colored(source).utf8))
        return LanguageConfiguration(language, name: name, queries: [.highlights: query])
    }
}

// colored removes the captures Ox gives no color, except those a predicate
// tests. Neon applies the last of a node's captures, while grammars write
// their queries for the first to win, so a catch-all such as
// (identifier) @variable would otherwise hide the function name it follows.
private func colored(_ source: String) -> String {
    var tested = Set<String>()
    for predicate in source.matches(of: /\(#[^()]*\)/) {
        for capture in predicate.output.matches(of: /@([\w.]+)/) { tested.insert(String(capture.output.1)) }
    }
    // A string literal, such as "@media", passes through whole.
    return source.replacing(/"(?:[^"\\]|\\.)*"|@([\w.]+)/) { token in
        guard let name = token.output.1.map(String.init) else { return String(token.output.0) }
        return Syntax.color(for: name) == nil && !tested.contains(name) ? "" : String(token.output.0)
    }
}

private func bundle(_ name: String) -> String { "TreeSitter\(name)_TreeSitter\(name)" }

// queriesDirectory finds a package's resource bundle in the app's
// resources, or beside the bundle OxKit is linked into, as in tests.
private func queriesDirectory(_ bundle: String) -> URL? {
    let containers = [Bundle.main.resourceURL, Bundle(for: BundleFinder.self).bundleURL.deletingLastPathComponent()]
    for container in containers.compactMap(\.self) {
        if let resources = Bundle(url: container.appending(path: "\(bundle).bundle"))?.resourceURL {
            return resources.appending(path: "queries")
        }
    }
    return nil
}

private final class BundleFinder {}

private let javaScript = [(bundle("JavaScript"), "highlights.scm")]
private let jsx = [(bundle("JavaScript"), "highlights-jsx.scm")]

// grammars are Ox's grammars by fence language and file extension or name.
private let grammars: [String: Grammar] = {
    let table: [(Grammar, [String])] = [
        (Grammar("Bash", { tree_sitter_bash() }), ["bash", "sh", "zsh", "shell", "shellscript"]),
        (Grammar("C", { tree_sitter_c() }), ["c", "h"]),
        (
            Grammar(
                "CPP", { tree_sitter_cpp() },
                queries: [(bundle("C"), "highlights.scm"), (bundle("CPP"), "highlights.scm")]),
            ["cpp", "c++", "cc", "cxx", "hpp", "hh", "hxx", "mm"]
        ),
        (Grammar("CSS", { tree_sitter_css() }), ["css"]),
        (Grammar("Go", { tree_sitter_go() }), ["go", "golang"]),
        (Grammar("HTML", { tree_sitter_html() }), ["html", "htm", "xhtml"]),
        (Grammar("JSON", { tree_sitter_json() }), ["json", "jsonc", "jsonl"]),
        (Grammar("Java", { tree_sitter_java() }), ["java"]),
        (Grammar("JavaScript", { tree_sitter_javascript() }, queries: javaScript + jsx), ["javascript", "js", "jsx", "mjs", "cjs"]),
        (Grammar("Python", { tree_sitter_python() }), ["python", "py", "pyi"]),
        (Grammar("Ruby", { tree_sitter_ruby() }), ["ruby", "rb", "gemfile", "rakefile"]),
        (Grammar("Rust", { tree_sitter_rust() }), ["rust", "rs"]),
        (Grammar("Swift", { tree_sitter_swift() }), ["swift"]),
        (Grammar("TOML", { tree_sitter_toml() }), ["toml"]),
        (
            Grammar(
                "TSX", { tree_sitter_tsx() },
                queries: javaScript + jsx + [("TreeSitterTypeScript_TreeSitterTSX", "highlights.scm")]),
            ["tsx"]
        ),
        (
            Grammar("TypeScript", { tree_sitter_typescript() }, queries: javaScript + [(bundle("TypeScript"), "highlights.scm")]),
            ["typescript", "ts", "mts", "cts"]
        ),
        (Grammar("YAML", { tree_sitter_yaml() }), ["yaml", "yml"]),
    ]
    var result: [String: Grammar] = [:]
    for (grammar, names) in table {
        for name in names { result[name] = grammar }
    }
    return result
}()

// colors are GitHub's Primer syntax colors, light and dark, by highlight
// name.
private let colors: [String: SyntaxColor] = {
    let comment = dynamic(light: 0x59636e, dark: 0x9198a1)
    let constant = dynamic(light: 0x0550ae, dark: 0x79c0ff)
    let entity = dynamic(light: 0x6639ba, dark: 0xd2a8ff)
    let tag = dynamic(light: 0x116329, dark: 0x7ee787)
    let keyword = dynamic(light: 0xcf222e, dark: 0xff7b72)
    let string = dynamic(light: 0x0a3069, dark: 0xa5d6ff)
    let variable = dynamic(light: 0x953800, dark: 0xffa657)
    return [
        "comment": comment,
        "keyword": keyword, "operator": keyword, "conditional": keyword, "repeat": keyword,
        "include": keyword, "exception": keyword, "storageclass": keyword, "punctuation.special": keyword,
        "string": string, "character": string, "string.special": string,
        "string.escape": tag, "escape": tag, "string.regex": tag, "string.regexp": tag,
        "number": constant, "float": constant, "boolean": constant, "constant": constant,
        "property": constant, "attribute": constant, "tag.attribute": constant, "label": constant,
        "variable.builtin": constant, "variable.member": constant, "field": constant,
        "function": entity, "method": entity, "constructor": entity,
        "type": variable, "class": variable, "module": variable, "namespace": variable,
        "tag": tag,
    ]
}()

private func dynamic(light: Int, dark: Int) -> SyntaxColor {
    func color(_ hex: Int) -> SyntaxColor {
        SyntaxColor(
            red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
    let (light, dark) = (color(light), color(dark))
#if os(macOS)
    return NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
#else
    return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
#endif
}
