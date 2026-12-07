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

    // Message is a send_message call's recipient, a session ID, and its text.
    public struct Message: Sendable, Equatable {
        public let to: String
        public let text: String
    }

    // Detail is what a call shows beyond its label and summary: a shell
    // call's command and output, or a send_message call's message.
    public enum Detail: Sendable, Equatable {
        case shell(Shell)
        case message(Message)
        case none
    }

    public let id: String
    // tool is the tool's name as the harness gives it, and input the call's
    // compactInput.
    public let tool: String
    public let input: [String: String]
    public var outcome: Outcome
    // images are the IDs of the images the tool's result returned.
    public var images: [String]
    // shell is a shell call's command and output. Other calls keep no result
    // text.
    public var shell: Shell?

    public init(
        id: String, tool: String, input: [String: String] = [:], outcome: Outcome, images: [String] = [],
        shell: Shell? = nil
    ) {
        self.id = id
        self.tool = tool
        self.input = input
        self.outcome = outcome
        self.images = images
        self.shell = shell
    }

    // label is the name the call's row shows.
    public func label(_ ox: OxTools) -> String { toolLabel(tool, ox) }

    // symbol is the SF Symbol the call's row shows.
    public func symbol(_ ox: OxTools) -> String { toolSymbol(tool, ox) }

    // summary is the first line of what the call acts on.
    public func summary(_ ox: OxTools) -> String { toolSummary(tool, input, ox) }

    // detail is a shell call's command, which the row shows expanded, or a
    // send_message call's recipient and text, which the row shows as a
    // message.
    public func detail(_ ox: OxTools) -> Detail {
        if let shell { return .shell(shell) }
        if ox.name(of: tool) == "send_message", let to = input["to"], let text = input["text"] {
            return .message(Message(to: to, text: text))
        }
        return .none
    }

    // sentMessage is a send_message call's message while the call runs or
    // once it succeeds. A send that fails or is stopped has none, so it shows
    // as a tool call that says which.
    public func sentMessage(_ ox: OxTools) -> Message? {
        guard case .message(let message) = detail(ox), outcome == .running || outcome == .done else { return nil }
        return message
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

// Excerpt is text split for a row that opens: its first nonblank line with
// its inline Markdown, which the row shows closed, and the text after it.
public struct Excerpt: Sendable, Equatable {
    public let first: AttributedString
    public let rest: String

    public init(_ text: String) {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        guard let i = lines.firstIndex(where: { !$0.allSatisfy(\.isWhitespace) }) else {
            first = ""
            rest = ""
            return
        }
        let line = lines[i].trimmingCharacters(in: .whitespaces)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        first = (try? AttributedString(markdown: line, options: options)) ?? AttributedString(line)
        rest = lines[(i + 1)...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// Row is one row of the transcript, the unit the view lays out. A long reply
// is several rows, one per Markdown chunk.
public struct Row: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        // input is the user's prompt text.
        case input(MarkdownChunk)
        // received is a message or report from another session: its sender's
        // label and its text.
        case received(from: String, text: String)
        // inputImages are a prompt's image IDs, after its text. first marks a
        // prompt with blank text, whose images are its first row.
        case inputImages([String], first: Bool)
        case reply(MarkdownChunk)
        // replyTail is the reply's open text, which the view parses.
        case replyTail(String)
        case reasoning(String)
        case tool(Tool)
        case error(String)
    }

    public let id: Int
    public var kind: Kind

    // isBlank is whether the row is reply text that holds only whitespace.
    public var isBlank: Bool {
        if case .replyTail(let text) = kind { text.allSatisfy(\.isWhitespace) } else { false }
    }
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
    // pending is the model and effort change oxd holds until the harness
    // applies it between turns, sent beside settings.
    public var pending: ModelEffort?
    // usage is the subscription usage the latest turn reported, empty until
    // one does.
    public private(set) var usage: [UsageWindow] = []
    // context is the context usage the harness last reported, nil until it
    // reports one or once it no longer knows it.
    public private(set) var context: ContextUsage?
    // taken holds the message_id of every prompt applied, which the chat reads
    // to tell a prompt its snapshot shows from one oxd dropped.
    public private(set) var taken: Set<String> = []
    // reply holds the open reply's text not yet closed into chunks. While it
    // is set, the last row is its .replyTail.
    private var reply: MarkdownChunker?
    private var nextID = 0

    public init() {}

    public init(snapshot: Snapshot) {
        settings = snapshot.settings
        pending = snapshot.pending
        for update in snapshot.history { apply(update) }
        queued = snapshot.queued
        approvals = snapshot.approvals
    }

    // Returns the first row that may have changed. Most updates touch only
    // the end; tool results can settle an earlier call.
    @discardableResult
    public mutating func apply(_ update: Update) -> Int {
        let tail = max(0, rows.count - 1)
        switch update {
        case .prompt(let input):
            closeReply()
            appendInput(input)
            if let id = input.messageID { taken.insert(id) }
            queued.removeAll { $0.messageID == input.messageID }
            return tail
        case .promptQueued(let input):
            queued.append(input)
        case .promptCancelled(let id):
            queued.removeAll { $0.messageID == id }
        case .textDelta(let text):
            appendReply(text)
            return tail
        case .reasoningDelta(let text):
            closeReply()
            if case .reasoning(let reasoning)? = rows.last?.kind {
                setLast(.reasoning(reasoning + text))
            } else {
                append(.reasoning(text))
            }
            return tail
        case .toolUse(let id, let tool, let input, let command):
            closeReply()
            let shell = command.map { Tool.Shell(command: $0) }
            append(.tool(Tool(id: id, tool: tool, input: input, outcome: .running, shell: shell)))
            return tail
        case .toolResult(let id, let isError, let text, let images):
            updateTools(where: { $0.id == id }) { tool in
                tool.outcome = isError ? .failed : .done
                if !images.isEmpty { tool.images = images }
                tool.shell?.output = text
            }
            return 0
        case .result(let isError, let text):
            // A successful result's text already arrived as text_delta.
            end()
            if isError { append(.error(text)) }
            return 0
        case .exited(let error):
            end()
            append(.error(error))
            return 0
        case .parked:
            end()
            return 0
        case .approval(let approval):
            if !approvals.contains(where: { $0.id == approval.id }) { approvals.append(approval) }
        case .approvalEnded(let id):
            approvals.removeAll { $0.id == id }
        case .usage(let windows):
            usage = windows
        case .context(let usage):
            context = usage
        case .state, .other:
            break
        }
        return rows.count
    }

    // end closes the reply and stops the turn's running tools.
    private mutating func end() {
        closeReply()
        updateTools(where: { $0.outcome == .running }) { $0.outcome = .stopped }
    }

    // append adds a row. A row that takes over a removed row's place takes its
    // id, so a streaming tail keeps its identity.
    private mutating func append(_ kind: Row.Kind, id: Int? = nil) {
        rows.append(Row(id: id ?? nextID, kind: kind))
        if id == nil { nextID += 1 }
    }

    private mutating func setLast(_ kind: Row.Kind) {
        rows[rows.count - 1].kind = kind
    }

    // appendReply adds reply text: the chunks it closes become rows, and the
    // open text stays the last row.
    private mutating func appendReply(_ text: String) {
        var id: Int?
        if reply == nil {
            reply = MarkdownChunker()
        } else {
            id = rows.removeLast().id
        }
        for chunk in reply!.append(text) {
            append(.reply(parseMarkdown(chunk)), id: id)
            id = nil
        }
        append(.replyTail(reply!.open), id: id)
    }

    // closeReply parses the open reply's rest into a row.
    private mutating func closeReply() {
        guard var chunker = reply else { return }
        reply = nil
        let id = rows.removeLast().id
        if let rest = chunker.finish() { append(.reply(parseMarkdown(rest)), id: id) }
    }

    // updateTools applies change to every tool row that matches.
    private mutating func updateTools(where matches: (Tool) -> Bool, _ change: (inout Tool) -> Void) {
        for i in rows.indices {
            guard case .tool(var tool) = rows[i].kind, matches(tool) else { continue }
            change(&tool)
            rows[i].kind = .tool(tool)
        }
    }

    // appendInput adds a prompt's rows: a received row for a message and for
    // each session report, or the user's text. A prompt's images follow its
    // text, and a prompt of images with blank text shows only them.
    private mutating func appendInput(_ input: Input) {
        let count = rows.count
        if let reports = input.reports {
            for report in reports { append(.received(from: report.fromLabel, text: report.text)) }
        } else if let from = input.fromLabel {
            append(.received(from: from, text: input.text))
        } else if input.images.isEmpty || !input.text.allSatisfy(\.isWhitespace) {
            append(.input(parseMarkdown(input.text)))
        }
        if !input.images.isEmpty { append(.inputImages(input.images, first: rows.count == count)) }
    }
}
