import Foundation

// Finding a phrase in the open conversation. `oxd` finds where it is, and the views highlight it
// there. `web/src/web/find.ts` is the web client's. A file's own view finds in it.

/// An entry with the phrase, and how many times it has it.
public struct Hit: Sendable, Equatable, Decodable {
    let position: Int
    let count: Int
}

/// What the user finds in the conversation, while the bar for it shows.
public struct Find: Sendable, Equatable {
    /// One of the matches: the `nth` of its entry, from 0.
    public struct Match: Sendable, Equatable {
        public let position: Int
        let nth: Int
    }

    /// What `oxd` found.
    struct Answer: Sendable, Equatable {
        let text: String
        /// Newest entry first.
        let hits: [Hit]
        /// The positions of their entries.
        fileprivate let positions: Set<Int>
        /// The conversation's newest entry as `oxd` was asked, as one after it can match.
        fileprivate(set) var newest: Int?
        /// Why it could not look.
        let error: String?

        init(text: String, hits: [Hit] = [], newest: Int?, error: String? = nil) {
            (self.text, self.hits, self.newest, self.error) = (text, hits, newest, error)
            positions = Set(hits.map(\.position))
        }
    }

    public internal(set) var text: String
    /// The last answer, which can be for a `text` from before.
    private(set) var answer: Answer?
    public private(set) var current: Match?
    /// How often the user has gone to a match, which can be the one they were at.
    public private(set) var visits = 0
    /// How often the user has asked for the bar, whose field then takes the focus.
    public internal(set) var asked = 1

    init(text: String) { self.text = text }

    private var hits: [Hit] { answer?.hits ?? [] }

    /// How many matches there are.
    public var total: Int { hits.reduce(0) { $0 + $1.count } }

    /// The place of the current match, from 0 for the newest.
    public var index: Int? {
        guard let current, let hit = hits.firstIndex(where: { $0.position == current.position }),
            current.nth < hits[hit].count
        else { return nil }
        return hits[..<hit].reduce(0) { $0 + $1.count } + hits[hit].count - 1 - current.nth
    }

    private func match(at index: Int) -> Match? {
        var left = index
        for hit in hits {
            if left < hit.count { return Match(position: hit.position, nth: hit.count - 1 - left) }
            left -= hit.count
        }
        return nil
    }

    /// Whether `oxd` has answered for the text, with the entry `newest` there.
    func isAnswered(at newest: Int?) -> Bool { answer?.text == text && answer?.newest == newest }

    /// Goes to the match `offset` older than the current one, around the ends.
    mutating func step(_ offset: Int) {
        guard let index else { return }
        current = match(at: ((index + offset) % total + total) % total)
        visits += 1
    }

    /// Takes the answer. It stays at its match while the same text is there, and otherwise goes to
    /// the newest.
    mutating func settle(_ new: Answer) {
        let same = answer?.text == new.text
        answer = new
        if same, index != nil { return }
        current = match(at: 0)
        visits += 1
    }

    /// Has `oxd` asked again, as the last connection can have left it unanswered.
    mutating func expire() { answer?.newest = nil }

    /// What the bar says of the matches, if anything.
    public var count: String {
        guard !isWhitespace(text), let answer, !isWhitespace(answer.text) else { return "" }
        if answer.error != nil { return "Can’t search" }
        return index.map { "\($0 + 1) of \(total)" } ?? "Not found"
    }

    /// Why `oxd` could not look.
    public var failure: String? { answer?.error }

    /// What the rows of the entry at `position` highlight, if it has the phrase.
    func marks(at position: Int) -> Marks? {
        guard let answer, answer.positions.contains(position) else { return nil }
        return .phrase(answer.text, at: current?.position == position ? current?.nth : nil)
    }
}

/// What a row highlights in its texts.
public struct Marks: Sendable, Equatable {
    public enum Mark: Sendable {
        /// What a search found.
        case found
        /// A match of a find, and the one the user is at.
        case match, current
    }

    private enum Target: Equatable {
        case words([String])
        case phrase(String)
    }

    private let target: Target
    /// The place of the current match among those yet to come, if it is one of them.
    private var at: Int?

    public static let none = words([])

    public static func words(_ words: [String]) -> Marks { Marks(target: .words(words)) }

    static func phrase(_ text: String, at index: Int?) -> Marks { Marks(target: .phrase(text), at: index) }

    /// Whether the current match is among those yet to come.
    public var leads: Bool { at != nil }

    private func ranges(in text: String) -> [NSRange] {
        switch target {
        case .words(let words): places(of: words, in: text)
        case .phrase(let phrase): places(ofPhrase: phrase, in: text)
        }
    }

    public func marks(in text: String) -> [(range: NSRange, mark: Mark)] {
        let ranges = ranges(in: text)
        if case .words = target { return ranges.map { ($0, .found) } }
        return ranges.enumerated().map { ($1, $0 == at ? .current : .match) }
    }

    /// What is left to highlight after `texts`.
    public func after(_ texts: [String]) -> Marks {
        guard let at else { return self }
        let left = at - texts.reduce(0) { $0 + ranges(in: $1).count }
        var rest = self
        rest.at = left < 0 ? nil : left
        return rest
    }

    public func after(_ blocks: ArraySlice<MarkdownBlock>) -> Marks { leads ? after(blocks.flatMap(\.texts)) : self }

    public func after(_ texts: some Sequence<AttributedString>) -> Marks {
        leads ? after(texts.map { String($0.characters) }) : self
    }

    /// What `row` highlights, and the rows after it of the same entry.
    fileprivate func split(at row: Row.Kind) -> (Marks, Marks) {
        let rest = after(row.said)
        var own = self
        if rest.leads { own.at = nil }
        return (own, rest)
    }
}

/// Where `phrase` is in `text`, in any case, as `oxd` finds it in what was said: any space in it
/// stands for any other, and for the end of a line.
private func places(ofPhrase phrase: String, in text: String) -> [NSRange] {
    let words = phrase.split(whereSeparator: \.isWhitespace).map { NSRegularExpression.escapedPattern(for: String($0)) }
    guard !words.isEmpty,
        let phrase = try? NSRegularExpression(pattern: words.joined(separator: "\\s+"), options: .caseInsensitive)
    else { return [] }
    return phrase.matches(in: text, range: NSRange(text.startIndex..., in: text)).map(\.range)
}

extension LiveTranscript {
    /// What the row highlights of `find`, or nil if its entry doesn't have the phrase.
    public func marks(of row: Row.ID, _ find: Find) -> Marks? {
        guard var marks = find.marks(at: row.position) else { return nil }
        guard marks.leads else { return marks }
        for part in entry(row.position) {
            let (own, rest) = marks.split(at: part.kind)
            if part.id == row { return own }
            marks = rest
        }
        return marks
    }

    /// The row with the match, or else its entry's first, once its entry is here.
    public func row(of match: Find.Match, _ find: Find) -> Row.ID? {
        let entry = entry(match.position)
        return (entry.first { marks(of: $0.id, find)?.leads == true } ?? entry.first)?.id
    }
}
