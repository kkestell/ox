import Foundation

// Search is what the user searches the sessions for, in place of the session
// list, and what oxd found, which can be for a text from before. On iPhone it
// begins without text.
public struct Search: Sendable, Equatable {
    public internal(set) var text: String
    var answer: (text: String, passages: Loaded<[Passage]>)?
    // entered is whether the first result opens once oxd answers.
    var entered = false

    // words are what the user typed, by word.
    public var words: [String] { text.split(whereSeparator: \.isWhitespace).map(String.init) }

    // query is what oxd searches for.
    var query: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    // failure is why oxd could not search.
    public var failure: String? {
        if case .failed(let message)? = answer?.passages { message } else { nil }
    }

    // isAnswered is whether oxd has answered for what the user typed.
    public var isAnswered: Bool { !query.isEmpty && answer?.text == query }

    public static func == (a: Search, b: Search) -> Bool {
        a.text == b.text && a.answer?.text == b.answer?.text && a.answer?.passages == b.answer?.passages
            && a.entered == b.entered
    }
}

// Found is the entry of a session's conversation that a search led to, and the
// words to highlight in it.
public struct Found: Sendable, Equatable {
    let position: Int
    public let words: [String]
}

// SearchResult is a session or draft a search found: for its title, or for
// passage, what was said in it.
public struct SearchResult: Sendable, Equatable, Identifiable {
    public struct ID: Hashable, Sendable {
        public let item: Selection
        // position is the passage's, if there is one.
        let position: Int?
    }

    public let item: Selection
    public let title: String
    // place is the workspace it is in, as the session list names it.
    public let place: String
    // session is nil for a draft.
    public let session: Session?
    public let passage: Passage?
    public var id: ID { ID(item: item, position: passage?.position) }
}

// SearchResults are what a search found, each session once.
public struct SearchResults: Sendable, Equatable {
    // titles are the drafts, newest first in each workspace, and then the
    // sessions, newest first.
    public var titles: [SearchResult] = []
    // conversations are newest session first.
    public var conversations: [SearchResult] = []

    public var isEmpty: Bool { titles.isEmpty && conversations.isEmpty }
}

// places are where words are in text, in order, in any case, as oxd finds
// them.
public func places(of words: [String], in text: String) -> [NSRange] {
    guard !words.isEmpty else { return [] }
    // The longest first, so a word within another doesn't cut it short.
    let pattern = words.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
    guard let words = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else { return [] }
    return words.matches(in: text, range: NSRange(text.startIndex..., in: text)).map(\.range)
}

// searchResults are what search finds in groups, whose drafts have labels.
func searchResults(_ search: Search, in groups: SessionGroups, labels: [String: String]) -> SearchResults {
    let words = search.words
    guard !words.isEmpty else { return SearchResults() }
    func matches(_ title: String) -> Bool { words.allSatisfy { !places(of: [$0], in: title).isEmpty } }
    let all = (groups.workspaces + groups.archived).flatMap { group in
        group.sessions.map { (session: $0.session, place: group.label) }
    }
    func result(_ session: Session, _ place: String, _ passage: Passage? = nil) -> SearchResult {
        SearchResult(
            item: .session(session.id), title: session.label, place: place, session: session, passage: passage)
    }
    let drafts = groups.workspaces.flatMap { group in
        group.drafts.compactMap { id in
            labels[id].flatMap { label in
                matches(label)
                    ? SearchResult(item: .newSession(id), title: label, place: group.label, session: nil, passage: nil)
                    : nil
            }
        }
    }
    let titled = all.filter { matches($0.session.label) }.sorted { $0.session.number > $1.session.number }
    var others = Dictionary(uniqueKeysWithValues: all.map { ($0.session.id, $0) })
    for (session, _) in titled { others[session.id] = nil }
    let passages = if case .value(let passages)? = search.answer?.passages { passages } else { [Passage]() }
    return SearchResults(
        titles: drafts + titled.map { result($0.session, $0.place) },
        conversations: passages.compactMap { passage in
            others[passage.sessionID].map { result($0.session, $0.place, passage) }
        })
}

extension Row.Kind {
    // said is each text that the row shows of what was said, in order.
    var said: [String] {
        switch self {
        case .input(let text): [text]
        case .received(_, let text), .replyTail(let text): parseMarkdown(text).flatMap(\.texts)
        case .reply(let blocks): blocks.flatMap(\.texts)
        default: []
        }
    }

    // has is whether the row's text has one of words.
    func has(_ words: [String]) -> Bool { said.contains { !places(of: words, in: $0).isEmpty } }
}

extension MarkdownBlock {
    var texts: [String] {
        switch self {
        case .paragraph(let text), .heading(_, let text): [String(text.characters)]
        case .list(let items): items.map { String($0.text.characters) }
        case .code(_, let code): [code]
        case .quote(let blocks): blocks.flatMap(\.texts)
        case .table(let rows): rows.joined().map { String($0.characters) }
        case .rule: []
        }
    }
}
