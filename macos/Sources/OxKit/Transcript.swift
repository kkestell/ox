import Foundation

public struct Tool: Sendable, Equatable {
    public enum Outcome: Sendable, Equatable {
        case running, done, failed, stopped
    }

    public let id: String
    public let label: String
    public let summary: String
    public var outcome: Outcome
}

// Row is one row of the transcript, the unit the view lays out. A long reply
// or prompt is several rows, one per Markdown chunk.
public struct Row: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        // input is a chunk of a prompt. first marks an input's first chunk,
        // and header names the sender of a message or report.
        case input(header: String?, chunk: MarkdownChunk, first: Bool)
        case reply(MarkdownChunk)
        // replyTail is the reply's open text, which the view parses.
        case replyTail(String)
        case reasoning(String)
        case tool(Tool)
        case error(String)
    }

    public let id: Int
    public var kind: Kind
}

// Transcript is a session's conversation as rows, built by applying its
// updates in order. A session/get history and the live stream build the same
// rows, as the protocol promises. Rows only append, except that the last row
// grows, the reply's open tail closes into chunks, and a tool's outcome
// settles.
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
    // reply holds the open reply's text not yet closed into chunks. While it
    // is set, the last row is its .replyTail.
    private var reply: MarkdownChunker?
    private var tools: [String: Int] = [:]
    private var running: [Int] = []

    public init() {}

    public init(snapshot: Snapshot) {
        settings = snapshot.settings
        for update in snapshot.history { apply(update) }
        queued = snapshot.queued
        approvals = snapshot.approvals
    }

    public mutating func apply(_ update: Update) {
        switch update {
        case .prompt(let input):
            closeReply()
            appendInput(input)
            if let id = input.messageID { taken.insert(id) }
            queued.removeAll { $0.messageID == input.messageID }
        case .promptQueued(let input):
            queued.append(input)
        case .promptCancelled(let id):
            queued.removeAll { $0.messageID == id }
        case .textDelta(let text):
            appendReply(text)
        case .reasoningDelta(let text):
            closeReply()
            if case .reasoning(var reasoning) = rows.last?.kind {
                rows[rows.count - 1].kind = .reasoning("")
                reasoning += text
                rows[rows.count - 1].kind = .reasoning(reasoning)
            } else {
                append(.reasoning(text))
            }
        case .toolUse(let id, let label, let summary):
            closeReply()
            tools[id] = rows.count
            running.append(rows.count)
            append(.tool(Tool(id: id, label: label, summary: summary, outcome: .running)))
        case .toolResult(let id, let isError):
            guard let index = tools[id], case .tool(var tool) = rows[index].kind else { return }
            tool.outcome = isError ? .failed : .done
            rows[index].kind = .tool(tool)
            running.removeAll { $0 == index }
        case .result(let isError, let text):
            // A successful result's text already arrived as text_delta.
            closeReply()
            stopTools()
            if isError { append(.error(text)) }
        case .exited(let error):
            closeReply()
            stopTools()
            append(.error(error))
        case .parked:
            stopTools()
        case .approval(let approval):
            if !approvals.contains(where: { $0.id == approval.id }) { approvals.append(approval) }
        case .approvalEnded(let id):
            approvals.removeAll { $0.id == id }
        case .state, .other:
            break
        }
    }

    private mutating func append(_ kind: Row.Kind) {
        rows.append(Row(id: rows.count, kind: kind))
    }

    // appendReply adds reply text: the chunks it closes become rows, and the
    // open text stays the last row.
    private mutating func appendReply(_ text: String) {
        if reply == nil {
            reply = MarkdownChunker()
        } else {
            rows.removeLast()
        }
        for chunk in reply!.append(text) {
            append(.reply(parseMarkdown(chunk)))
        }
        append(.replyTail(reply!.open))
    }

    // closeReply parses the open reply's rest into a row.
    private mutating func closeReply() {
        guard var chunker = reply else { return }
        reply = nil
        rows.removeLast()
        if let rest = chunker.finish() { append(.reply(parseMarkdown(rest))) }
    }

    // stopTools marks the tools still running since the last result or exit
    // as stopped.
    private mutating func stopTools() {
        for index in running {
            if case .tool(var tool) = rows[index].kind {
                tool.outcome = .stopped
                rows[index].kind = .tool(tool)
            }
        }
        running.removeAll()
    }

    // appendInput adds a prompt's rows: a message is headed with its sender's
    // label, and each session report with its own.
    private mutating func appendInput(_ input: Input) {
        var first = true
        if let reports = input.reports {
            for report in reports { appendInputText(report.text, header: report.fromLabel, first: &first) }
        } else {
            appendInputText(input.text, header: input.fromLabel, first: &first)
        }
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
