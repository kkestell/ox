import Observation

/// A row that keeps its identity while its text grows or its call settles. The transcript view reads
/// the list of rows, and each row's view its own contents and its predecessor's.
@MainActor
@Observable
public final class LiveRow: Identifiable {
    public let id: Row.ID
    public fileprivate(set) var value: Row

    fileprivate init(_ row: Row) {
        id = row.id
        value = row
    }

    public var kind: Row.Kind { value.kind }
}

/// The open conversation, from one of its entries to its end. It publishes only the rows that
/// change, so a streamed word doesn't redraw the whole transcript.
@MainActor
@Observable
public final class LiveTranscript {
    @ObservationIgnored private var conversation = Conversation()
    /// How many of `rows` each entry has.
    @ObservationIgnored private var counts: [Int] = []
    public private(set) var rows: [LiveRow] = []
    /// How many rows were put before those there were, in all.
    public private(set) var prepended = 0
    /// Whether the conversation has entries before these.
    public private(set) var hasEarlier = false
    /// The messages the agent has yet to take, oldest first.
    public private(set) var waiting: [Prompt] = []
    public private(set) var approvals: [Approval] = []
    /// Whether a call of the turn under way runs.
    public private(set) var toolRunning = false
    /// Whether the last turn failed, which holds the queue.
    public private(set) var failed = false

    public init() {}

    init(_ conversation: Conversation) {
        load(conversation)
    }

    /// The position of the first entry.
    var first: Int { conversation.entries.first?.position ?? 0 }

    /// The position of the last entry, if there are any.
    var last: Int? { conversation.entries.last?.position }

    /// The rows of the entry at `position`, once it is here.
    func entry(_ position: Int) -> ArraySlice<LiveRow> {
        rows.drop { $0.id.position < position }.prefix { $0.id.position == position }
    }

    /// The row of what a search found, once its entry is here: the first with one of the words, or else
    /// the entry's first.
    public func row(of found: Found) -> Row.ID? {
        let entry = entry(found.position)
        return (entry.first { $0.kind.has(found.words) } ?? entry.first)?.id
    }

    /// The whole reply so far, even for a row that closed while it was streaming.
    public func replyMarkdown(for row: Row.ID) -> String? {
        let index = row.position - first
        guard conversation.entries.indices.contains(index) else { return nil }
        return conversation.entries[index].replyMarkdown
    }

    /// Takes the conversation as `oxd` sent it anew, keeping the entries before it that still join
    /// it.
    func load(_ new: Conversation) {
        let start = new.entries.first?.position ?? 0
        let kept = first <= start ? conversation.entries.prefix(start - first) : []
        let joins = kept.count == start - first
        var next = new
        if joins {
            next.entries = kept + new.entries
            next.outputs = conversation.outputs.merging(new.outputs) { $1 }
        }
        next.settle()
        conversation = next
        // Rows keep their identity, so those the reader sees stay in place.
        let held = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
        rows = next.entries.flatMap(\.rows).map { row in
            guard let live = held[row.id] else { return LiveRow(row) }
            if live.value != row { live.value = row }
            return live
        }
        counts = next.entries.map(\.rows.count)
        publish()
    }

    /// Adds the entries just before these.
    func prepend(_ earlier: Conversation) {
        guard let last = earlier.entries.last, last.position == first - 1 else { return }
        var earlier = earlier
        earlier.settle()
        conversation.entries = earlier.entries + conversation.entries
        conversation.outputs.merge(earlier.outputs) { held, _ in held }
        counts = earlier.entries.map(\.rows.count) + counts
        let added = earlier.entries.flatMap(\.rows).map(LiveRow.init)
        rows = added + rows
        prepended += added.count
        publish()
    }

    /// Applies changes in the order `oxd` sent them.
    func apply(_ changes: [Response]) {
        var changed: Set<Int> = []
        for change in changes {
            if let index = apply(change) { changed.insert(index) }
        }
        for index in changed.sorted() { publish(index) }
        publish()
    }

    /// Applies a change and returns the index of the entry it changed, if any.
    private func apply(_ change: Response) -> Int? {
        switch change {
        case .entry(var entry):
            // Changes to entries before the first come with them, once read.
            let index = entry.position - first
            guard index >= 0, index <= conversation.entries.count else { return nil }
            if let output = entry.call.flatMap({ conversation.outputs[$0.key] }) { entry.did(output) }
            if index == conversation.entries.count {
                conversation.entries.append(entry)
                counts.append(0)
            } else {
                conversation.entries[index] = entry
            }
            return index
        case .append(let position, let text, let complete):
            let index = position - first
            guard conversation.entries.indices.contains(index) else { return nil }
            conversation.entries[index].append(text, complete: complete)
            return index
        case .called(let key, let output):
            conversation.outputs[key] = output
            guard let index = conversation.entries.lastIndex(where: { $0.call?.key == key }) else { return nil }
            conversation.entries[index].did(output)
            return index
        case .waiting(let prompts): conversation.waiting = prompts
        case .approvals(let approvals): conversation.approvals = approvals
        default: break
        }
        return nil
    }

    /// Publishes the rows of the entry at `index`: new contents before the list of rows changes.
    private func publish(_ index: Int) {
        let start = rows.count - counts[index...].reduce(0, +)
        let new = conversation.entries[index].rows
        let shared = min(counts[index], new.count)
        for i in 0..<shared where rows[start + i].value != new[i] { rows[start + i].value = new[i] }
        if counts[index] != new.count {
            rows.replaceSubrange((start + shared)..<(start + counts[index]), with: new[shared...].map(LiveRow.init))
            counts[index] = new.count
        }
    }

    /// Publishes everything but the rows.
    private func publish() {
        if hasEarlier != (first > 0) { hasEarlier = first > 0 }
        if waiting != conversation.waiting { waiting = conversation.waiting }
        if approvals != conversation.approvals { approvals = conversation.approvals }
        let turn = conversation.entries.reversed().prefix { $0.outcome == nil }
        let running = turn.contains { $0.call?.status == .running }
        if toolRunning != running { toolRunning = running }
        let failed = if case .failed? = conversation.entries.last?.outcome { true } else { false }
        if self.failed != failed { self.failed = failed }
    }
}
