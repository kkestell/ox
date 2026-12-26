import Foundation

/// `text` with only its links to the web and to mail addresses. The apps can't open any other.
public func webLinks(_ text: AttributedString) -> AttributedString {
    var result = text
    for run in text.runs {
        guard let link = run.link else { continue }
        if !["http", "https", "mailto"].contains(link.scheme?.lowercased()) { result[run.range].link = nil }
    }
    return result
}

/// The link to a page of the web that a tool call names, nil if `url` is another kind.
public func webLink(_ url: String) -> URL? {
    guard let link = URL(string: url), ["http", "https"].contains(link.scheme?.lowercased()) else { return nil }
    return link
}
