import Foundation

/// `text` with its links to the web and to mail addresses, and with links to those of `files`, by the
/// path an agent wrote, that it links to or names in code. The apps can't open any other.
public func linkingFiles(_ text: AttributedString, _ files: [String: String]) -> AttributedString {
    var result = text
    for run in text.runs where !isWeb(run.link) {
        result[run.range].link = reference(in: text, run).flatMap { named in
            files[named.path].map { fileLink($0, named.lines) }
        }
    }
    return result
}

/// The paths that may name files in `text`.
public func pathsNamed(in text: AttributedString) -> [String] {
    text.runs.filter { !isWeb($0.link) }.compactMap { reference(in: text, $0)?.path }.filter { !$0.isEmpty }
}

private func reference(in text: AttributedString, _ run: AttributedString.Runs.Run) -> Reference? {
    if let link = run.link { return referenceInLink(link) }
    guard run.inlinePresentationIntent?.contains(.code) == true else { return nil }
    return referenceInCode(String(text[run.range].characters))
}

private func isWeb(_ link: URL?) -> Bool { ["http", "https", "mailto"].contains(link?.scheme?.lowercased()) }

/// The link to a page of the web that a tool call names, nil if `url` is another kind.
public func webLink(_ url: String) -> URL? {
    guard let link = URL(string: url), ["http", "https"].contains(link.scheme?.lowercased()) else { return nil }
    return link
}
