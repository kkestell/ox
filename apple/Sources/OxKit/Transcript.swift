import Foundation

public struct Tool: Sendable, Equatable {
    public enum Outcome: Sendable, Equatable {
        case running, done, failed, stopped
    }

    // Status is what a tool row shows: its outcome, or waiting while it runs
    // and an approval waiting on the user names it.
    public enum Status: Sendable, Equatable {
        case running, waiting, done, failed, stopped
    }

    // Shell is a shell call's command and, once it returns, its result's
    // text, which its row shows expanded.
    public struct Shell: Sendable, Equatable {
        public let command: String
        public var output: String?
    }

    public let id: String
    public let label: String
    public let summary: String
    public var outcome: Outcome
    // images are the IDs of the images the tool's result returned.
    public var images: [String] = []
    // shell is set for a shell call only. Other calls keep neither input nor
    // result text.
    public var shell: Shell?

    public init(
        id: String, label: String, summary: String, outcome: Outcome, images: [String] = [], shell: Shell? = nil
    ) {
        self.id = id
        self.label = label
        self.summary = summary
        self.outcome = outcome
        self.images = images
        self.shell = shell
    }

    // status takes the IDs of the tool calls whose approvals wait on the user.
    public func status(awaiting: Set<String>) -> Status {
        switch outcome {
        case .running: awaiting.contains(id) ? .waiting : .running
        case .done: .done
        case .failed: .failed
        case .stopped: .stopped
        }
    }
}

// Work is a run of a turn's reasoning and tool calls, folded into one group.
// While the turn runs, each run between replies is its own group. When the
// turn ends, its groups and the replies between them fold into one group, and
// the reply after the turn's last tool or reasoning becomes its final.
public struct Work: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        case running
        // paused is a group a reply followed while its turn goes on.
        case paused(ended: Date)
        case done(ended: Date, final: [Row])
    }

    public let started: Date
    public var phase: Phase
    public var items: [Row]

    public var ended: Date? {
        switch phase {
        case .running: nil
        case .paused(let ended), .done(let ended, _): ended
        }
    }

    public var final: [Row] {
        if case .done(_, let final) = phase { final } else { [] }
    }
}

// formatDuration writes a duration as 45s, 2m 30s, or 1h 5m, rounded down.
public func formatDuration(_ interval: TimeInterval) -> String {
    let seconds = Int(max(0, interval))
    if seconds >= 3600 { return "\(seconds / 3600)h \(seconds % 3600 / 60)m" }
    if seconds >= 60 { return "\(seconds / 60)m \(seconds % 60)s" }
    return "\(seconds)s"
}

// Row is one row of the transcript, the unit the view lays out. A long reply
// or prompt is several rows, one per Markdown chunk.
public struct Row: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        // input is a chunk of a prompt. first marks an input's first chunk,
        // and header names the sender of a message or report.
        case input(header: String?, chunk: MarkdownChunk, first: Bool)
        // inputImages are a prompt's image IDs, after its text. first marks a
        // prompt with blank text, whose images are its first row.
        case inputImages([String], first: Bool)
        case reply(MarkdownChunk)
        // replyTail is the reply's open text, which the view parses.
        case replyTail(String)
        case reasoning(String)
        case tool(Tool)
        case error(String)
        // work is a turn's folded work. A turn with no reasoning or tool call
        // has none.
        case work(Work)
    }

    public let id: Int
    public var kind: Kind
}

// Transcript is a session's conversation as rows, built by applying its
// updates in order. A session/get history and the live stream build the same
// rows, as the protocol promises. Rows only append, except that the last row
// grows, the reply's open tail closes into chunks, and a tool's outcome
// settles. While a turn runs, each run of its reasoning and tool calls folds
// into a work group, and its replies sit between the groups. The running group
// is the last row, and its items hold the same rows a flat transcript would.
// When the turn ends, its groups and replies fold into one group.
public struct Transcript: Sendable {
    public private(set) var rows: [Row] = []
    public private(set) var queued: [Input] = []
    // approvals are the tool calls waiting for an answer, in arrival order.
    public private(set) var approvals: [Approval] = []
    // settings are the session's settings, which oxd sends with the snapshot
    // and in session/configured.
    public var settings = Settings()
    // taken holds the message_id of every prompt applied, which the chat reads
    // to tell a prompt its snapshot shows from one oxd dropped.
    public private(set) var taken: Set<String> = []
    // reply holds the open reply's text not yet closed into chunks, and the
    // time its text last grew. While it is set, the last row is its .replyTail.
    private var reply: (chunker: MarkdownChunker, at: Date)?
    private var nextID = 0
    // turnStart is the time of the prompt that began the turn running.
    private var turnStart: Date?

    public init() {}

    public init(snapshot: Snapshot) {
        settings = snapshot.settings
        for entry in snapshot.history { apply(entry.update, at: entry.time) }
        queued = snapshot.queued
        approvals = snapshot.approvals
    }

    // apply takes an update and the time oxd published it.
    public mutating func apply(_ update: Update, at time: Date) {
        switch update {
        case .prompt(let input):
            closeReply()
            closeWork(at: time)
            appendInput(input)
            turnStart = time
            if let id = input.messageID { taken.insert(id) }
            queued.removeAll { $0.messageID == input.messageID }
        case .promptQueued(let input):
            queued.append(input)
        case .promptCancelled(let id):
            queued.removeAll { $0.messageID == id }
        case .textDelta(let text):
            if !text.allSatisfy(\.isWhitespace) { pauseWork(at: time) }
            appendReply(text, at: time)
        case .reasoningDelta(let text):
            openWork(at: time)
            if case .reasoning(let reasoning)? = lastItem?.kind {
                setLast(.reasoning(reasoning + text))
            } else {
                append(.reasoning(text))
            }
        case .toolUse(let id, let label, let summary, let command):
            openWork(at: time)
            let shell = command.map { Tool.Shell(command: $0) }
            append(.tool(Tool(id: id, label: label, summary: summary, outcome: .running, shell: shell)))
        case .toolResult(let id, let isError, let text, let images):
            updateTools(where: { $0.id == id }) { tool in
                tool.outcome = isError ? .failed : .done
                if !images.isEmpty { tool.images = images }
                tool.shell?.output = text
            }
        case .result(let isError, let text):
            // A successful result's text already arrived as text_delta.
            end(at: time)
            if isError { append(.error(text)) }
        case .exited(let error):
            end(at: time)
            append(.error(error))
        case .parked:
            end(at: time)
        case .approval(let approval):
            if !approvals.contains(where: { $0.id == approval.id }) { approvals.append(approval) }
        case .approvalEnded(let id):
            approvals.removeAll { $0.id == id }
        case .state, .other:
            break
        }
    }

    // end closes the reply and the turn's work, and stops its running tools.
    private mutating func end(at time: Date) {
        closeReply()
        stopTools()
        closeWork(at: time)
        turnStart = nil
    }

    // The open group is the running group, which is the last row. Reasoning
    // and tool rows go in its items, or in rows when no group is open.
    private var openIndex: Int? {
        if case .work(let work)? = rows.last?.kind, work.phase == .running { rows.count - 1 } else { nil }
    }

    // lastItem is the transcript's newest row, inside the open group if there is one.
    private var lastItem: Row? {
        if case .work(let work)? = rows.last?.kind, work.phase == .running { work.items.last } else { rows.last }
    }

    // editItems edits the open group's items, or rows when none is open.
    private mutating func editItems(_ body: (inout [Row]) -> Void) {
        guard let i = openIndex, case .work(var work) = rows[i].kind else { return body(&rows) }
        // Release the group's storage so the edit happens in place.
        rows[i].kind = .error("")
        body(&work.items)
        rows[i].kind = .work(work)
    }

    // append adds a row. A row that takes over a removed row's place takes its
    // id, so a streaming tail keeps its identity.
    private mutating func append(_ kind: Row.Kind, id: Int? = nil) {
        let row = Row(id: id ?? nextID, kind: kind)
        if id == nil { nextID += 1 }
        editItems { $0.append(row) }
    }

    private mutating func setLast(_ kind: Row.Kind) {
        editItems { $0[$0.count - 1].kind = kind }
    }

    private static func isReply(_ row: Row) -> Bool {
        switch row.kind {
        case .reply, .replyTail: true
        default: false
        }
    }

    // isTurnStart is whether a row ends what came before the current turn.
    private static func isTurnStart(_ row: Row) -> Bool {
        switch row.kind {
        case .input, .inputImages, .error: true
        case .work(let work): if case .done = work.phase { true } else { false }
        default: false
        }
    }

    // openWork closes the open reply and, unless a group is running, starts
    // one where the reply last grew, or at the turn's prompt. A turn without a
    // prompt starts at its first item.
    private mutating func openWork(at time: Date) {
        let replied = reply?.at
        closeReply()
        guard openIndex == nil else { return }
        let work = Work(started: replied ?? turnStart ?? time, phase: .running, items: [])
        rows.append(Row(id: nextID, kind: .work(work)))
        nextID += 1
    }

    // pauseWork ends the running group at time, when a reply follows it. A
    // blank reply already inside it moves out with the reply.
    private mutating func pauseWork(at time: Date) {
        guard let i = openIndex, case .work(var work) = rows[i].kind else { return }
        let split = work.items.lastIndex { !Self.isReply($0) }.map { $0 + 1 } ?? 0
        let replies = Array(work.items[split...])
        work.items.removeSubrange(split...)
        work.phase = .paused(ended: time)
        rows[i].kind = .work(work)
        rows.append(contentsOf: replies)
    }

    // closeWork folds the turn's groups, the replies between them, and the
    // replies before the first, into one group ended at time: the reply after
    // its last tool or reasoning becomes its final. The group keeps the first
    // group's id. The reply's open tail is closed first.
    private mutating func closeWork(at time: Date) {
        let start = rows.lastIndex(where: Self.isTurnStart).map { $0 + 1 } ?? 0
        guard let first = rows[start...].first(where: { if case .work = $0.kind { true } else { false } }),
              case .work(let firstWork) = first.kind
        else { return }
        var items: [Row] = []
        for row in rows[start...] {
            if case .work(let work) = row.kind { items += work.items } else { items.append(row) }
        }
        let split = items.lastIndex { !Self.isReply($0) }.map { $0 + 1 } ?? 0
        let final = Array(items[split...])
        items.removeSubrange(split...)
        let work = Work(started: turnStart ?? firstWork.started, phase: .done(ended: time, final: final), items: items)
        rows.replaceSubrange(start..., with: [Row(id: first.id, kind: .work(work))])
    }

    // appendReply adds reply text: the chunks it closes become rows, and the
    // open text stays the last row.
    private mutating func appendReply(_ text: String, at time: Date) {
        var id: Int?
        if reply == nil {
            reply = (MarkdownChunker(), time)
        } else {
            id = lastItem?.id
            editItems { $0.removeLast() }
            reply!.at = time
        }
        for chunk in reply!.chunker.append(text) {
            append(.reply(parseMarkdown(chunk)), id: id)
            id = nil
        }
        append(.replyTail(reply!.chunker.open), id: id)
    }

    // closeReply parses the open reply's rest into a row.
    private mutating func closeReply() {
        guard var chunker = reply?.chunker else { return }
        reply = nil
        let id = lastItem?.id
        editItems { $0.removeLast() }
        if let rest = chunker.finish() { append(.reply(parseMarkdown(rest)), id: id) }
    }

    // stopTools marks the tools still running as stopped, in closed groups
    // too: a mid-turn prompt closes the group of a turn that goes on.
    private mutating func stopTools() {
        updateTools(where: { $0.outcome == .running }) { $0.outcome = .stopped }
    }

    // updateTools applies change to every tool in a work group that matches.
    private mutating func updateTools(where matches: (Tool) -> Bool, _ change: (inout Tool) -> Void) {
        for i in rows.indices {
            guard case .work(let work) = rows[i].kind else { continue }
            let hits = work.items.indices.filter {
                if case .tool(let tool) = work.items[$0].kind { matches(tool) } else { false }
            }
            if hits.isEmpty { continue }
            guard case .work(var work) = rows[i].kind else { continue }
            // Release the group's storage so the edit happens in place.
            rows[i].kind = .error("")
            for j in hits {
                if case .tool(var tool) = work.items[j].kind {
                    change(&tool)
                    work.items[j].kind = .tool(tool)
                }
            }
            rows[i].kind = .work(work)
        }
    }

    // appendInput adds a prompt's rows: a message is headed with its sender's
    // label, and each session report with its own. A prompt's images follow
    // its text, and a prompt of images with blank text shows only them.
    private mutating func appendInput(_ input: Input) {
        var first = true
        if let reports = input.reports {
            for report in reports { appendInputText(report.text, header: report.fromLabel, first: &first) }
        } else if input.images.isEmpty || !input.text.allSatisfy(\.isWhitespace) {
            appendInputText(input.text, header: input.fromLabel, first: &first)
        }
        if !input.images.isEmpty { append(.inputImages(input.images, first: first)) }
    }

    private mutating func appendInputText(_ text: String, header: String?, first: inout Bool) {
        var chunker = MarkdownChunker()
        var chunks = chunker.append(text)
        if let rest = chunker.finish() { chunks.append(rest) }
        let parsed = chunks.isEmpty ? [MarkdownChunk()] : chunks.map(parseMarkdown)
        for (i, chunk) in parsed.enumerated() {
            append(.input(header: i == 0 ? header : nil, chunk: chunk, first: first))
            first = false
        }
    }
}
