import Foundation

/// A tool call as the transcript shows it.
public struct ToolCall: Sendable, Equatable {
    /// How the call went. A cancelled one never ran, or how it ended is unknown.
    public enum Status: Sendable, Equatable {
        case running, done, failed, cancelled

        init(_ status: Item.CallStatus) {
            switch status {
            case .pending, .running: self = .running
            case .succeeded: self = .done
            case .failed: self = .failed
            case .notRun, .unknown: self = .cancelled
            }
        }
    }

    public let key: CallKey
    public let name: String
    public let arguments: JSONValue
    public let status: Status
    /// The text the agent got, omitted for successful calls with recorded output.
    public let result: String?
    /// What it did, once `oxd` says.
    public internal(set) var output: Output?

    public init(
        key: CallKey, name: String, arguments: JSONValue, status: Status, result: String? = nil, output: Output? = nil
    ) {
        self.key = key
        self.name = name
        self.arguments = arguments
        self.status = status
        self.result = result
        self.output = output
    }
}

/// The end of a shell command that outlived its call.
public struct EndedCommand: Sendable, Equatable {
    public let description: String
    public let exit: Exit
    /// Whether it was asked to stop.
    public let stopped: Bool
    /// What it printed.
    public let printed: String
}

/// What a run of a scheduled job printed, or that Ox deleted the job.
public struct JobMessage: Sendable, Equatable {
    public let description: String
    /// How the run ended, or nil if the job was deleted.
    public let exit: Exit?
    /// What it printed, or why it was deleted.
    public let text: String
}

/// Text split for a row that opens: its first nonblank line with its inline Markdown, which the row
/// shows closed, and the text after it.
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

/// One row of the transcript, the unit the view lays out. A long reply is several rows, one per
/// Markdown chunk.
public struct Row: Sendable, Equatable, Identifiable {
    /// The position of the row's entry, and the row's place in it.
    public struct ID: Hashable, Sendable {
        public let position: Int
        public let part: Int
    }

    public enum Kind: Sendable, Equatable {
        /// The user's prompt, as typed.
        case input(String)
        /// A message from another session, by its name.
        case received(from: String, text: String)
        /// The IDs of a message's images, after its text. `first` marks a message without any.
        case inputImages([String], first: Bool)
        case reply(MarkdownChunk)
        /// The reply's open text, which the view parses.
        case replyTail(String)
        case reasoning(String)
        case tool(ToolCall)
        case ended(EndedCommand)
        case job(JobMessage)
        case notice(String)
        /// News of the pull request at an address, which the agent opened.
        case news(url: String, String)
        case error(String)
    }

    public let id: ID
    public let kind: Kind

    /// Whether the row is reply text that holds only whitespace.
    public var isBlank: Bool {
        if case .replyTail(let text) = kind { isWhitespace(text) } else { false }
    }
}

/// One item of a conversation as rows. An empty message and a turn that completed have none.
public struct Entry: Sendable, Equatable {
    /// Its place in the conversation, which only grows.
    public let position: Int
    public private(set) var rows: [Row] = []
    /// How its turn ended, if it ends one.
    let outcome: Item.Outcome?
    /// The original Markdown across all the reply's rows, including its open tail.
    private(set) var replyMarkdown: String?
    /// The open reply's text not yet closed into chunks. While it is set, the last row is its
    /// `.replyTail`.
    private var reply: MarkdownChunker?

    public init(position: Int, work: Int, _ item: Item) {
        self.position = position
        outcome = if case .outcome(let outcome) = item { outcome } else { nil }
        switch item {
        case .message(let message): messageRows(message).forEach { add($0) }
        case .text(let text, thinking: true, _):
            if !isWhitespace(text) { add(.reasoning(text)) }
        case .text(let text, thinking: false, let complete):
            replyMarkdown = ""
            reply = MarkdownChunker()
            extend(text, complete)
        case .tool(let id, let name, let arguments, let status, let result):
            let told = result.map(\.told).joined(separator: "\n\n")
            add(.tool(ToolCall(
                key: CallKey(work: work, call: id), name: name, arguments: arguments, status: .init(status),
                result: result.isEmpty ? nil : told)))
        case .outcome(.completed): break
        case .outcome(.interrupted): add(.notice("Interrupted"))
        case .outcome(.truncated): add(.notice("Output limit reached"))
        case .outcome(.failed(let reason)): add(.error(reason))
        }
    }

    var call: ToolCall? {
        if case .tool(let call)? = rows.first?.kind { call } else { nil }
    }

    mutating func did(_ output: Output) {
        guard var call else { return }
        call.output = output
        rows = [Row(id: rows[0].id, kind: .tool(call))]
    }

    /// Adds streamed text, the last of it if `complete`.
    mutating func append(_ text: String, complete: Bool) {
        if reply != nil {
            rows.removeLast()
            extend(text, complete)
        } else if case .reasoning(let held)? = rows.first?.kind {
            rows = [Row(id: rows[0].id, kind: .reasoning(held + text))]
        } else if !isWhitespace(text) {
            add(.reasoning(text))
        }
    }

    /// Adds reply text: the chunks it closes become rows, and the open text stays the last row.
    private mutating func extend(_ text: String, _ complete: Bool) {
        replyMarkdown?.append(text)
        for chunk in reply!.append(text) { add(.reply(parseMarkdown(chunk))) }
        if !complete {
            add(.replyTail(reply!.open))
            return
        }
        if let rest = reply!.finish() { add(.reply(parseMarkdown(rest))) }
        reply = nil
    }

    private mutating func add(_ kind: Row.Kind) {
        rows.append(Row(id: Row.ID(position: position, part: rows.count), kind: kind))
    }
}

/// The rows of a message, whether the agent has taken it or not.
public func messageRows(_ message: Message) -> [Row.Kind] {
    let text = message.text
    let blank = isWhitespace(text)
    var rows: [Row.Kind] =
        switch message.from {
        case .command(let description, let exit, let stopped):
            [.ended(EndedCommand(description: description, exit: exit, stopped: stopped, printed: text))]
        case .job(let description, let exit):
            [.job(JobMessage(description: description, exit: exit, text: text))]
        case _ where blank: []
        case .user: [.input(text)]
        case .session(let name): [.received(from: name, text: text)]
        case .ox: [.notice(text)]
        case .pullRequest(let url): [.news(url: url, text)]
        }
    if !message.images.isEmpty { rows.append(.inputImages(message.images, first: rows.isEmpty)) }
    return rows
}

/// What `oxd` says of a conversation: its newest entries, what their calls did, and what waits.
struct Conversation: Sendable {
    var entries: [Entry] = []
    var outputs: [CallKey: Output] = [:]
    var waiting: [Prompt] = []
    var approvals: [Approval] = []

    /// Adds one of the responses that a conversation begins with.
    mutating func add(_ response: Response) {
        switch response {
        case .entry(let entry): entries.append(entry)
        case .called(let key, let output): outputs[key] = output
        case .waiting(let prompts): waiting = prompts
        case .approvals(let approvals): self.approvals = approvals
        default: break
        }
    }

    /// Gives each call what it did.
    mutating func settle() {
        for i in entries.indices {
            if let output = entries[i].call.flatMap({ outputs[$0.key] }) { entries[i].did(output) }
        }
    }
}

extension JSONValue {
    /// One block of a call's result: its text, or its JSON if it is something else.
    fileprivate var told: String {
        if case .object(let fields) = self, let text = fields["text"]?.string { text } else { pretty }
    }
}

func isWhitespace(_ text: String) -> Bool { text.allSatisfy(\.isWhitespace) }
