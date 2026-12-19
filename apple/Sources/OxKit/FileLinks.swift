import Foundation

// relativePath is an absolute path inside directory relative to it, "." for
// the directory itself, and any other path as it is, as the web client's
// files.ts shows paths.
public func relativePath(_ path: String, in directory: String?) -> String {
    guard let directory, path.hasPrefix("/") else { return path }
    let base = withoutTrailingSlashes(directory)
    if path == base { return "." }
    guard let rest = suffix(of: path, after: base + "/") else { return path }
    return rest.isEmpty ? "." : rest
}

// FileLinks are the paths a session's transcript links to the file viewer:
// a path in the session's directory, which opens relative to it, or in
// another checkout of its workspace, which opens absolute. A relative path
// starts at its author's directory, the base. It ports the web client's
// files.ts.
public struct FileLinks: Sendable, Equatable {
    // directory is the viewing session's, whose viewer opens the files.
    public let directory: String
    // base is the directory a relative path starts at, nil when its author
    // is unknown, which leaves relative paths unlinked.
    public let base: String?
    // checkouts are the workspace's path and the directories of its other
    // unarchived sessions that have worktrees, sorted.
    public let checkouts: [String]

    // authored is the links of text by the session at directory, nil for an
    // unknown author, as the viewing session still opens them.
    public func authored(by directory: String?) -> FileLinks {
        FileLinks(directory: self.directory, base: directory, checkouts: checkouts)
    }

    // target is the path session/read_file takes for path, resolved against
    // the base, or nil when the path lies in no checkout, names a checkout
    // itself, or is relative with no base.
    public func target(_ path: String) -> String? {
        let start: String
        if path.hasPrefix("/") {
            start = path
        } else if let base, !path.isEmpty {
            start = base + "/" + path
        } else {
            return nil
        }
        var parts: [Substring] = []
        for part in start.split(separator: "/") {
            if part == ".." {
                _ = parts.popLast()
            } else if part != "." {
                parts.append(part)
            }
        }
        let absolute = "/" + parts.joined(separator: "/")
        // A checkout is a directory, which session/read_file refuses, even
        // where it lies inside another checkout.
        let roots = ([directory] + checkouts).map(withoutTrailingSlashes)
        if roots.contains(absolute) { return nil }
        if let relative = nonempty(suffix(of: absolute, after: roots[0] + "/")) { return relative }
        let inCheckout = checkouts.contains { nonempty(suffix(of: absolute, after: withoutTrailingSlashes($0) + "/")) != nil }
        return inCheckout ? absolute : nil
    }

    // target(href:) is the file a Markdown link's destination opens: a
    // schemeless path, or a file URL on this host, without its query,
    // fragment, or trailing :line or :line:column.
    func target(href: String) -> String? {
        var path: String
        if href.lowercased().hasPrefix("file:") {
            guard let url = URL(string: href), url.host() == nil || url.host() == "" || url.host() == "localhost"
            else { return nil }
            path = url.path(percentEncoded: true)
        } else {
            if href.hasPrefix("//") || href.hasPrefix("#") || hasScheme(href) { return nil }
            path = String(href.prefix { $0 != "?" && $0 != "#" })
        }
        guard let decoded = path.removingPercentEncoding else { return nil }
        return target(withoutLine(decoded))
    }

    // url is the link a transcript's text carries to the file at target.
    public static func url(_ target: String) -> URL {
        var components = URLComponents()
        components.scheme = fileLinkScheme
        components.host = "file"
        components.queryItems = [URLQueryItem(name: "path", value: target)]
        return components.url!
    }

    // file is the target a link made by url opens, or nil for any other URL.
    public static func file(_ url: URL) -> String? {
        guard url.scheme == fileLinkScheme else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "path" }?.value
    }
}

private let fileLinkScheme = "ox-file"

extension Listing {
    // fileLinks are the links of the session's transcript, nil when the
    // session is not listed or is archived.
    public func fileLinks(_ id: String) -> FileLinks? {
        guard let session = sessions[id], !session.archived,
            let workspace = workspaces.first(where: { $0.id == session.workspaceID })
        else { return nil }
        var checkouts: Set<String> = [workspace.path]
        for peer in order[workspace.id] ?? [] {
            if let peer = sessions[peer], peer.worktree != nil, !peer.archived { checkouts.insert(peer.directory) }
        }
        return FileLinks(directory: session.directory, base: session.directory, checkouts: checkouts.sorted())
    }
}

// linkingFiles is text with the links a transcript shows, as the web client's
// markdown.ts makes them. Web and mail links stay. A file or schemeless link
// that FileLinks resolves becomes a link to the file, and a bare absolute path
// outside links and code does too. Every other link is dropped, and with no
// links every file link is.
public func linkingFiles(_ text: AttributedString, _ links: FileLinks?) -> AttributedString {
    var result = text
    var bare: [(Range<AttributedString.Index>, URL)] = []
    for run in text.runs {
        if let link = run.link {
            let scheme = link.scheme?.lowercased()
            if ["http", "https", "mailto"].contains(scheme) { continue }
            result[run.range].link = links?.target(href: link.absoluteString).map(FileLinks.url)
        } else if let links, run.inlinePresentationIntent?.contains(.code) != true {
            // Offsets count Unicode scalars, which the run and its string share.
            let characters = String(text[run.range].characters)
            let scalars = characters.unicodeScalars
            for (range, path) in barePaths(in: characters) {
                guard let target = links.target(href: path) else { continue }
                let start = text.unicodeScalars.index(
                    run.range.lowerBound, offsetBy: scalars.distance(from: scalars.startIndex, to: range.lowerBound))
                let end = text.unicodeScalars.index(
                    start, offsetBy: scalars.distance(from: range.lowerBound, to: range.upperBound))
                bare.append((start..<end, FileLinks.url(target)))
            }
        }
    }
    for (range, url) in bare { result[range].link = url }
    return result
}

// barePaths are the absolute paths in text that markdown.ts links: a slash,
// not a double slash, at the start or after whitespace or an opening
// bracket or quote, running to whitespace, a quote, a backtick, or a
// bracket. A path followed by an opening bracket, one ending in a slash, and
// one with no slash after its first are not paths. Trailing punctuation is not
// part of a path. Each path's destination percent-encodes %, # and ?.
func barePaths(in text: String) -> [(Range<String.Index>, String)] {
    let before: Set<Character> = ["(", "[", "<", "\"", "'"]
    let stops: Set<Character> = ["\"", "'", "`", "(", ")", "[", "]", "<", ">"]
    var paths: [(Range<String.Index>, String)] = []
    var i = text.startIndex
    var previous: Character?
    while i < text.endIndex {
        let next = text.index(after: i)
        guard text[i] == "/", previous.map({ $0.isWhitespace || before.contains($0) }) ?? true,
            next == text.endIndex || text[next] != "/"
        else {
            previous = text[i]
            i = next
            continue
        }
        var end = next
        while end < text.endIndex, !text[end].isWhitespace, !stops.contains(text[end]) { end = text.index(after: end) }
        var path = text[i..<end]
        previous = text[text.index(before: end)]
        i = end
        if end < text.endIndex, text[end] == "(" || text[end] == "[" { continue }
        while let last = path.last, ".,;:!?".contains(last) { path = path.dropLast() }
        if path.hasSuffix("/") || !path.dropFirst().contains("/") { continue }
        var href = ""
        for character in path {
            switch character {
            case "%": href += "%25"
            case "#": href += "%23"
            case "?": href += "%3F"
            default: href.append(character)
            }
        }
        paths.append((path.startIndex..<path.endIndex, href))
    }
    return paths
}

// withoutLine is a path without a trailing :line or :line:column.
private func withoutLine(_ path: String) -> String {
    var rest = Substring(path)
    for _ in 0..<2 {
        let digits = rest.reversed().prefix { $0.isASCII && $0.isNumber }.count
        guard digits > 0, rest.dropLast(digits).last == ":" else { break }
        rest = rest.dropLast(digits + 1)
    }
    return String(rest)
}

// hasScheme is whether href opens with a URL scheme, such as "https:".
private func hasScheme(_ href: String) -> Bool {
    guard let colon = href.firstIndex(of: ":"), let first = href.first, first.isASCII, first.isLetter else { return false }
    return href[..<colon].allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "+.-".contains($0)) }
}

private func withoutTrailingSlashes(_ path: String) -> String {
    var path = Substring(path)
    while path.hasSuffix("/") { path = path.dropLast() }
    return String(path)
}

// suffix is what follows prefix in path, compared byte for byte, or nil when
// path does not start with prefix.
private func suffix(of path: String, after prefix: String) -> String? {
    guard path.utf8.starts(with: prefix.utf8) else { return nil }
    return String(decoding: path.utf8.dropFirst(prefix.utf8.count), as: UTF8.self)
}

private func nonempty(_ text: String?) -> String? {
    text.flatMap { $0.isEmpty ? nil : $0 }
}
