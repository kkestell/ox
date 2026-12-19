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

    // Shell is a shell call's command and the result its row shows.
    public struct Shell: Sendable, Equatable {
        public struct Result: Sendable, Equatable {
            public let output: String
            public var detail: String? = nil
        }

        public let command: String
        public var result: Result?

        init(command: String, output: String? = nil) {
            self.command = command
            result = output.map { Result(output: $0) }
        }
    }

    // Message is a message call's recipient and its text.
    public struct Message: Sendable, Equatable {
        // Recipient is a send_message call's session ID, or a create_session
        // call's new child's name.
        public enum Recipient: Sendable, Equatable {
            case session(String)
            case child(name: String)
        }

        public let recipient: Recipient
        public let text: String
    }

    // Detail is what a call shows beyond its label and summary: a shell
    // call's command and output, or a message call's message.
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
    public func summary(_ ox: OxTools) -> ToolSummary { toolSummary(tool, input, ox) }

    // detail is a shell call's command, which the row shows expanded, or a
    // message call's recipient and text, which the row shows as a message: a
    // send_message call with a nonblank recipient and text, or a
    // create_session call with a nonblank name and message.
    public func detail(_ ox: OxTools) -> Detail {
        if let shell { return .shell(shell) }
        let nonblank = { (field: String) in input[field].flatMap { $0.allSatisfy(\.isWhitespace) ? nil : $0 } }
        switch ox.name(of: tool) {
        case "send_message":
            if let to = nonblank("to"), let text = nonblank("text") {
                return .message(Message(recipient: .session(to), text: text))
            }
        case "create_session":
            if let name = nonblank("name"), let text = nonblank("message") {
                return .message(Message(recipient: .child(name: name), text: text))
            }
        default: break
        }
        return .none
    }

    // sentMessage is a message call's message while the call runs or
    // once it succeeds. A send that fails or is stopped has none, so it shows
    // as a tool call that says which.
    public func sentMessage(_ ox: OxTools) -> Message? {
        guard case .message(let message) = detail(ox), outcome == .running || outcome == .done else { return nil }
        return message
    }

    fileprivate mutating func finish(isError: Bool, text: String, images: [String]) {
        outcome = isError ? .failed : .done
        if !images.isEmpty { self.images = images }
        guard shell != nil else { return }
        shell?.result = Shell.Result(output: text)
        guard tool == oxShellTool || tool == oxProcessTool else { return }
        let data = Data(text.utf8)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let process = try? decoder.decode(ShellProcess.self, from: data) {
            shell?.result = Shell.Result(output: process.output, detail: process.detail)
            if tool == oxShellTool, case .ended(let termination, _) = process.state {
                outcome = termination.outcome
            }
        } else if tool == oxProcessTool, !isError {
            switch input["action"] {
            case "list":
                if let processes = try? decoder.decode([ShellProcess].self, from: data) {
                    let lines = processes.map { "\($0.detail)  \(firstLine(of: $0.command))" }
                    shell?.result = Shell.Result(output: lines.isEmpty ? "No shell processes" : lines.joined(separator: "\n"))
                }
            case "write":
                if let write = try? decoder.decode(ShellWrite.self, from: data) {
                    let detail = write.stdinClosed ? " · stdin closed" : ""
                    shell?.result = Shell.Result(output: "Bytes written: \(write.bytesWritten)\(detail)")
                }
            default: break
            }
        }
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

private struct ShellWrite: Decodable {
    let bytesWritten: Int
    let stdinClosed: Bool

    enum CodingKeys: String, CodingKey {
        case bytesWritten = "bytes_written"
        case stdinClosed = "stdin_closed"
    }
}

public extension ShellProcess {
    var status: Tool.Status {
        if case .ended(let termination, _) = state { return termination.status }
        return .running
    }

    // The process list adds elapsed time to the transcript's result detail
    // when the row is open. Only the transcript carries command output.
    func shell(expanded: Bool, now: Date) -> Tool.Shell {
        var shell = Tool.Shell(command: command)
        if expanded {
            let elapsed = (finishedAt ?? now).timeIntervalSince(startedAt)
            let duration = elapsed < 1 ? "<1s" : formatElapsed(elapsed)
            shell.result = Tool.Shell.Result(output: "", detail: "\(detail) · \(duration)")
        }
        return shell
    }

    fileprivate var detail: String {
        let status: String
        switch state {
        case .waiting: status = "Running"
        case .background: status = "Background"
        case .stopping: status = "Stopping"
        case .ended(let termination, _): status = termination.detail
        }
        return "\(status) · \(processID)"
    }
}

private extension ShellTermination {
    var detail: String {
        let result: String
        switch kind {
        case .exit(let code): result = "Exit \(code)"
        case .signal(let code): result = "Signal \(code)"
        }
        return stopped ? "Stopped · \(result)" : result
    }

    var outcome: Tool.Outcome {
        if stopped { return .stopped }
        return kind == .exit(0) ? .done : .failed
    }

    var status: Tool.Status {
        switch outcome {
        case .done: .done
        case .stopped: .stopped
        default: .failed
        }
    }
}

public extension ShellCompletion {
    var shell: Tool.Shell {
        var shell = Tool.Shell(command: command)
        shell.result = Tool.Shell.Result(output: output, detail: "\(termination.detail) · \(processID)")
        return shell
    }

    var status: Tool.Status { termination.status }

    var summary: String { firstLine(of: command) }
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
        // received is a message or report from another session: its sender
        // and its text.
        case received(Sender, text: String)
        // inputImages are a prompt's image IDs, after its text. first marks a
        // prompt with blank text, whose images are its first row.
        case inputImages([String], first: Bool)
        case reply(MarkdownChunk)
        // replyTail is the reply's open text, which the view parses.
        case replyTail(String)
        case reasoning(String)
        case tool(Tool)
        case shellCompletion(ShellCompletion)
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
    // processes are the session's shell processes in oxd's order, which oxd
    // sends with the snapshot and replaces whole in each processes update.
    public private(set) var processes: [ShellProcess] = []
    // usage is the subscription usage the latest turn reported, empty until
    // one does.
    public private(set) var usage: [UsageWindow] = []
    // context is the context usage the harness last reported, nil until it
    // reports one or once it no longer knows it.
    public private(set) var context: ContextUsage?
    // followUps are the prompts oxd holds for after the turn, which oxd sends
    // with the snapshot and in session/follow_ups.
    public var followUps: [FollowUp] = []
    // unfinished are the IDs of the tool calls with no result, until the
    // turn ends.
    public private(set) var unfinished: Set<String> = []
    // reply holds the open reply's text not yet closed into chunks. While it
    // is set, the last row is its .replyTail.
    private var reply: MarkdownChunker?
    private var nextID = 0

    public init() {}

    public init(snapshot: Snapshot) {
        settings = snapshot.settings
        processes = snapshot.processes
        for update in snapshot.history { apply(update) }
        queued = snapshot.queued
        approvals = snapshot.approvals
        followUps = snapshot.followUps
    }

    // Returns the first row that may have changed. Most updates touch only
    // the end; tool results can settle an earlier call.
    @discardableResult
    public mutating func apply(_ update: Update) -> Int {
        let tail = max(0, rows.count - 1)
        switch update {
        case .prompt(let input, _, _):
            closeReply()
            appendInput(input)
            queued.removeAll { $0.messageID == input.messageID }
            return tail
        case .promptQueued(let input):
            queued.append(input)
        case .promptCancelled(let id, let error):
            queued.removeAll { $0.messageID == id }
            if let error, !error.allSatisfy(\.isWhitespace) {
                closeReply()
                append(.error(error))
                return tail
            }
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
            unfinished.insert(id)
            return tail
        case .toolResult(let id, let isError, let text, let images):
            unfinished.remove(id)
            updateTools(where: { $0.id == id }) { $0.finish(isError: isError, text: text, images: images) }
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
        case .processes(let rows):
            processes = rows
        case .state, .other:
            break
        }
        return rows.count
    }

    // end closes the reply and stops the turn's running tools.
    private mutating func end() {
        closeReply()
        unfinished = []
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

    // appendInput adds rows for a completion, message, reports, or user prompt.
    private mutating func appendInput(_ input: Input) {
        if let completion = input.shellCompletion {
            append(.shellCompletion(completion))
            return
        }
        let count = rows.count
        if let reports = input.reports {
            for report in reports { append(.received(report.sender, text: report.text)) }
        } else if let sender = input.sender {
            append(.received(sender, text: input.text))
        } else if input.images.isEmpty || !input.text.allSatisfy(\.isWhitespace) {
            append(.input(parseMarkdown(input.text)))
        }
        if !input.images.isEmpty { append(.inputImages(input.images, first: rows.count == count)) }
    }
}
