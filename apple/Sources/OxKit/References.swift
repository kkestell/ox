import Foundation

// The files that agents name, and links to them. `web/src/web/references.ts` is the web client's.

/// Lines of a file, whose first is 1.
public struct Lines: Hashable, Sendable {
    public let first: Int
    public let last: Int

    public init(first: Int, last: Int) {
        self.first = first
        self.last = max(first, last)
    }

    /// Where they are in `text`, with the end of the last, or nil if it has fewer.
    public func range(in text: String) -> NSRange? {
        var (line, offset, start) = (1, 0, first == 1 ? 0 : nil)
        for unit in text.utf16 {
            if unit == 0x0A {
                if let start, line == last { return NSRange(start...offset) }
                line += 1
                if line == first { start = offset + 1 }
            }
            offset += 1
        }
        return start.map { NSRange($0..<offset) }
    }
}

/// A file as an agent names it, or as its link does, and its lines if it names some.
public struct Reference: Equatable, Sendable {
    public let path: String
    public let lines: Lines?
}

/// What the path `text`, which can end with lines, such as `:28`, `:28:5`, `:28-40`, `#L28` or
/// `#L28-L40`, refers to. Of several, as in `:28-40,52`, the first count.
private func reference(_ text: String) -> Reference {
    let suffix = /(?::|#L)([0-9]+)(?:[-–]L?([0-9]+))?(?::[0-9]+)?(?:, ?L?[0-9]+(?:[-–]L?[0-9]+)?)*$/
    guard let match = text.firstMatch(of: suffix),
        let first = Int(match.1)
    else { return Reference(path: text, lines: nil) }
    let lines = Lines(first: first, last: match.2.flatMap { Int($0) } ?? first)
    return Reference(path: String(text[..<match.range.lowerBound]), lines: lines)
}

/// What the code `text` in a sentence refers to, if it reads as a file: it has a folder, an extension
/// or lines.
func referenceInCode(_ text: String) -> Reference? {
    let reference = reference(text)
    guard reference.path.wholeMatch(of: /[\p{L}\p{N}_.\/@+~()\[\]\-]*[\p{L}\p{N}_]/) != nil else { return nil }
    return reference.lines != nil || reference.path.contains(/\/|\.\p{L}[A-Za-z0-9_]*$/) ? reference : nil
}

/// What `link`, one that doesn't lead to the web, refers to.
func referenceInLink(_ link: URL) -> Reference {
    let text = link.relativeString
    let reference = reference(text.removingPercentEncoding ?? text)
    // A section of a Markdown file isn't part of its path.
    return reference.lines == nil
        ? Reference(path: String(reference.path.prefix { $0 != "#" }), lines: nil) : reference
}

/// The link to the lines of the file at `path`, an absolute path.
public func fileLink(_ path: String, _ lines: Lines? = nil) -> URL {
    var link = URLComponents()
    link.scheme = "file"
    link.host = ""
    link.path = path
    link.fragment = lines.map { "L\($0.first)-L\($0.last)" }
    // An absolute path always makes a URL.
    return link.url!
}

/// The file that `link` leads to, if it is one from `fileLink`.
public func linkedFile(_ link: URL) -> Reference? {
    guard link.isFileURL else { return nil }
    return Reference(path: link.path(percentEncoded: false), lines: reference("#\(link.fragment ?? "")").lines)
}
