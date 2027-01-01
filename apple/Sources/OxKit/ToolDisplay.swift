import Foundation

/// A line of a diff.
public struct DiffLine: Sendable, Equatable {
    public enum Kind: Sendable, Equatable {
        case same, removed, added
    }

    public let kind: Kind
    /// Its number in the file, if known.
    public let number: Int?
    public let text: String
}

/// How a call of one of Ox's tools, or of an MCP server's, shows: what it does, what it is about,
/// how it went and what opening it shows. `web/src/web/toolView.ts` is the web client's.
public struct ToolDisplay: Sendable, Equatable {
    /// A part of what opening a call shows.
    public enum Body: Sendable, Equatable {
        /// Code in the language of a file's extension, whose lines count from `first` if they have
        /// numbers.
        case code(String, language: String, first: Int?)
        case diff([DiffLine])
        case matches(path: String, [Output.Match])
        case text(String)
        /// The paths of files, a line for each.
        case files([String])
        /// A stored image, by its ID.
        case image(String, name: String)
        case markdown(String)
        /// A page on the web and what it says.
        case page(url: String, title: String, text: String)
        /// A link to a session.
        case session(String)
    }

    /// An SF Symbol.
    public var symbol: String
    /// What the call does, such as `Read`.
    public var verb: String
    /// What it does that to, or empty.
    public var subject = ""
    /// Whether the subject is code, such as a path.
    public var isCode = false
    /// Whether the subject is the path of a file.
    public var isFile = false
    /// More about the subject, or empty.
    public var note = ""
    /// How it went, or empty.
    public var detail = ""
    public var bodies: [Body] = []
}

extension ToolDisplay {
    /// How to show `call` in a session that works in `directory`.
    public init(_ call: ToolCall, directory: String) {
        self.init(call.name, call.arguments, call.output, directory: directory)
        guard call.output == nil else { return }
        let told = call.result ?? ""
        if call.status == .failed {
            let first = told.trimmingCharacters(in: .whitespacesAndNewlines).prefix { !$0.isNewline }
            detail = reason(String(first).replacing("\(directory)/", with: ""), without: subject)
        } else if confirming.contains(call.name) {
            return
        }
        bodies += plain(told)
    }

    /// How to show a call of the tool `name` with `arguments` that did `output`, if that is known.
    public init(_ name: String, _ arguments: JSONValue, _ output: Output?, directory: String) {
        if let show = tools[name] {
            self = show(Call(arguments: arguments, output: output, directory: directory))
        } else {
            self.init(symbol: "wrench.and.screwdriver", verb: name)
            bodies = arguments == .null || arguments == .object([:]) ? [] : plain(arguments.pretty)
            // oxd names an MCP server's tools after the server. A call the agent got wrong can
            // name any tool.
            guard let end = name.range(of: "__") else { return }
            verb = "Call"
            subject = String(name[end.upperBound...])
            isCode = true
            note = "on \(name[..<end.lowerBound])"
        }
    }

    /// How to show the end of a shell command.
    public init(_ ended: EndedCommand) {
        self.init(symbol: "terminal", verb: "Ended:", subject: ended.description)
        detail = ended.exit.told(stopped: ended.stopped)
        bodies = plain(ended.printed)
    }

    /// How to show what a scheduled job printed, or that Ox deleted it.
    public init(_ job: JobMessage) {
        self.init(symbol: "clock", verb: job.exit == nil ? "Deleted job:" : "Job printed:", subject: job.description)
        detail = job.exit?.told(stopped: false) ?? ""
        bodies = plain(job.text)
    }
}

extension EndedCommand {
    public var status: ToolCall.Status { stopped || exit == .code(0) ? .done : .failed }
}

/// An argument of a call, by its name.
public struct Argument: Sendable, Equatable, Identifiable {
    public let name: String
    public let value: String
    public var id: String { name }
}

extension Approval {
    /// The tool's name, such as "SetDirectory".
    public var label: String {
        tool.split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined()
    }

    public func display(directory: String) -> ToolDisplay {
        ToolDisplay(tool, arguments, nil, directory: directory)
    }

    /// The arguments that `display` leaves out, for a user who must know all that a call would do.
    public var otherArguments: [Argument] {
        // The display of a tool that isn't Ox's shows them all.
        guard tools[tool] != nil, case .object(let fields) = arguments else { return [] }
        let seen = shownArguments[tool] ?? []
        return fields.sorted { $0.key < $1.key }.compactMap { name, value in
            if seen.contains(name) || value == .bool(false) || value == .object([:]) { return nil }
            return Argument(name: name, value: value.string ?? value.pretty)
        }
    }
}

/// What a replacement changed, each run of lines that went away ahead of what took its place. `line`
/// is the number of the first, if known. A final newline that only one of the sides has shows as a
/// blank line.
func diff(_ before: String, _ after: String, line: Int?) -> [DiffLine] {
    let ended = before.hasSuffix("\n") && after.hasSuffix("\n")
    func split(_ side: String) -> [Substring] {
        (ended ? side.dropLast() : side[...]).split(separator: "\n", omittingEmptySubsequences: false)
    }
    let (old, new) = (split(before), split(after))
    let changes = new.difference(from: old)
    var (removed, added): (Set<Int>, Set<Int>) = ([], [])
    for case .remove(let offset, _, _) in changes.removals { removed.insert(offset) }
    for case .insert(let offset, _, _) in changes.insertions { added.insert(offset) }
    var lines: [DiffLine] = []
    func show(_ kind: DiffLine.Kind, _ side: [Substring], _ index: Int) {
        lines.append(DiffLine(kind: kind, number: line.map { $0 + index }, text: String(side[index])))
    }
    var (from, to) = (0, 0)
    while from < old.count || to < new.count {
        if removed.contains(from) {
            show(.removed, old, from)
            from += 1
        } else if added.contains(to) {
            show(.added, new, to)
            to += 1
        } else {
            show(.same, new, to)
            from += 1
            to += 1
        }
    }
    return lines
}

/// What a tool's display is made from.
private struct Call {
    let arguments: JSONValue
    let output: Output?
    let directory: String

    subscript(name: String) -> JSONValue? {
        if case .object(let fields) = arguments { fields[name] } else { nil }
    }

    func text(_ name: String) -> String { self[name]?.string ?? "" }

    /// `path` relative to the session's directory, if it is in it.
    func short(_ path: String) -> String { shortPath(path, in: directory) }

    /// Where a search looked, unless everywhere in the working directory.
    var scope: String {
        let path = text("path")
        return [path.isEmpty ? "" : "in \(short(path))", text("glob")].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// Text to open, or nothing if it is blank.
private func plain(_ text: String) -> [ToolDisplay.Body] { isWhitespace(text) ? [] : [.text(text)] }

private func markdown(_ text: String) -> [ToolDisplay.Body] { isWhitespace(text) ? [] : [.markdown(text)] }

private func code(_ path: String, _ text: String, first: Int) -> [ToolDisplay.Body] {
    text.isEmpty ? [] : [.code(text, language: URL(filePath: path).pathExtension, first: first)]
}

private func missed(_ skipped: String?) -> [ToolDisplay.Body] {
    skipped.map { [.text("Not everything was searched: \($0)")] } ?? []
}

extension Exit {
    fileprivate func told(stopped: Bool) -> String {
        if stopped { return "stopped" }
        return switch self {
        case .signal(let signal): "signal \(signal)"
        case .code(0): ""
        case .code(let code): "exit \(code)"
        }
    }
}

extension ShellProcess {
    /// How it is doing, in a word or two.
    fileprivate var told: String {
        switch state {
        case .waiting, .background: "running"
        case .stopping: "stopping"
        case .ended(.code(0), stopped: false, _): "exit 0"
        case .ended(let exit, let stopped, _): exit.told(stopped: stopped)
        }
    }
}

/// Why a call failed, from `message`, without the `subject` its row names.
private func reason(_ message: String, without subject: String) -> String {
    if subject.isEmpty { return message }
    if message.hasPrefix("\(subject) ") { return String(message.dropFirst(subject.count + 1)) }
    guard let named = message.firstRange(of: "\(subject): ") else { return message }
    return String(message[named.upperBound...])
}

/// Every tool `oxd` gives its agents.
private let tools: [String: @Sendable (Call) -> ToolDisplay] = [
    "read": { call in
        let path = call.text("path")
        var show = ToolDisplay(symbol: "doc.text", verb: "Read", subject: call.short(path), isCode: true, isFile: true)
        switch call.output {
        case .viewed(let image)?: show.bodies = [.image(image, name: show.subject)]
        case .read(let first, let lines)?: show.bodies = code(path, lines.map { $0 + "\n" }.joined(), first: first)
        default: break
        }
        return show
    },
    "write": { call in
        // The agent's own path can be relative to a directory it has since left.
        let path = if case .written(let path)? = call.output { path } else { call.text("path") }
        return ToolDisplay(
            symbol: "square.and.pencil", verb: "Write", subject: call.short(path), isCode: true, isFile: true,
            bodies: code(path, call.text("content"), first: 1))
    },
    "edit": { call in
        var show = ToolDisplay(symbol: "pencil", verb: "Edit", isCode: true, isFile: true)
        if case .edited(let path, let line, let before, let after)? = call.output {
            show.subject = call.short(path)
            show.bodies = [.diff(diff(before, after, line: line))]
        } else {
            show.subject = call.short(call.text("path"))
            show.bodies = [.diff(diff(call.text("old_string"), call.text("new_string"), line: nil))]
        }
        return show
    },
    "glob": { call in
        var show = ToolDisplay(
            symbol: "folder", verb: "Find files", subject: call.text("pattern"), isCode: true, note: call.scope)
        if case .files(let paths, let skipped)? = call.output {
            show.bodies = (paths.isEmpty ? [] : [.files(paths.map(call.short))]) + missed(skipped)
        }
        return show
    },
    "grep": { call in
        var show = ToolDisplay(
            symbol: "magnifyingglass", verb: "Search", subject: call.text("pattern"), isCode: true, note: call.scope)
        if case .matches(let matches, let skipped)? = call.output {
            var files: [(path: String, matches: [Output.Match])] = []
            for match in matches {
                if files.last?.path != match.path { files.append((match.path, [])) }
                files[files.count - 1].matches.append(match)
            }
            show.bodies = files.map { .matches(path: call.short($0.path), $0.matches) } + missed(skipped)
        }
        return show
    },
    "show_image": { call in
        ToolDisplay(symbol: "photo", verb: "Show", subject: call.short(call.text("path")), isCode: true, isFile: true)
    },
    "web_search": { call in
        var show = ToolDisplay(symbol: "globe", verb: "Search the web for", subject: call.text("query"))
        if case .array(let domains)? = call["domains"] {
            show.note = "on \(domains.compactMap(\.string).joined(separator: ", "))"
        }
        if case .pages(let pages)? = call.output {
            show.bodies = pages.map { .page(url: $0.url, title: $0.title.isEmpty ? $0.url : $0.title, text: $0.excerpt) }
        }
        return show
    },
    "web_fetch": { call in
        var show = ToolDisplay(symbol: "globe", verb: "Read", subject: call.text("url"), isCode: true)
        if case .fetched(let url, let text)? = call.output {
            show.subject = url
            show.bodies = [.page(url: url, title: url, text: text)]
        }
        return show
    },
    "shell": { call in
        var show = ToolDisplay(symbol: "terminal", verb: call.text("description"))
        show.bodies = [.code(call.text("command"), language: "sh", first: nil)]
        if case .ran(let process, let printed)? = call.output {
            if case .ended(let exit, let stopped, _) = process.state { show.detail = exit.told(stopped: stopped) }
            show.bodies += plain(printed)
        }
        return show
    },
    "shell_process": { call in
        // An approval has it, but the agent's own arguments only have an ID.
        let named = call.text("description")
        let unnamed = named.isEmpty ? "a command" : named
        switch call.text("action") {
        case "read":
            var show = ToolDisplay(symbol: "terminal", verb: "Check", subject: unnamed)
            if case .checked(let process, let printed)? = call.output {
                show.subject = process.description
                show.detail = process.told
                show.bodies = plain(printed)
            }
            return show
        case "write":
            var show = ToolDisplay(symbol: "terminal", verb: "Send input to", subject: unnamed)
            if case .sent(let description)? = call.output { show.subject = description }
            if call["close_stdin"] == .bool(true) { show.note = "and close its input" }
            // Shows each newline, as sending one alone answers a prompt.
            let sent = call.text("text").replacing("\n", with: "↵\n")
            if !sent.isEmpty { show.bodies = [.text(sent)] }
            return show
        case "stop":
            var show = ToolDisplay(symbol: "stop.circle", verb: "Stop", subject: unnamed)
            if case .stopping(let description)? = call.output { show.subject = description }
            return show
        default:
            var show = ToolDisplay(symbol: "list.bullet", verb: "List commands")
            if case .commands(let processes)? = call.output {
                show.bodies = plain(processes.map { "\($0.description) (\($0.told))" }.joined(separator: "\n"))
            }
            return show
        }
    },
    "cron": { call in
        switch call.text("action") {
        case "create":
            return ToolDisplay(
                symbol: "clock", verb: "Schedule", subject: call.text("description"),
                note: "at \(call.text("schedule"))",
                bodies: [.code(call.text("command"), language: "sh", first: nil)])
        case "delete":
            var show = ToolDisplay(symbol: "stop.circle", verb: "Delete job")
            if case .unscheduled(let description)? = call.output { show.subject = description }
            return show
        default:
            var show = ToolDisplay(symbol: "list.bullet", verb: "List jobs")
            if case .jobs(let jobs)? = call.output {
                show.bodies = plain(jobs.map { "\($0.description) (\($0.schedule))" }.joined(separator: "\n"))
            }
            return show
        }
    },
    "set_directory": { call in
        let directory = if case .moved(let directory)? = call.output { directory } else { call.text("directory") }
        return ToolDisplay(symbol: "folder", verb: "Move to", subject: directory, isCode: true)
    },
    "create_session": { call in
        var show = ToolDisplay(symbol: "plus.bubble", verb: "Start", subject: call.text("name"))
        var chosen = [call.text("harness")]
        if case .object(let settings)? = call["settings"] {
            chosen += ["model", "effort"].compactMap { settings[$0]?.string }
        }
        chosen.removeAll(where: \.isEmpty)
        if !chosen.isEmpty { show.note = "on \(chosen.joined(separator: ", "))" }
        show.bodies = markdown(call.text("message"))
        if case .started(let session)? = call.output { show.bodies.append(.session(session)) }
        return show
    },
    "send_message": { acting($0, "paperplane", "Message", on: "to") },
    "interrupt_session": { acting($0, "stop.circle", "Interrupt") },
    "archive_session": { acting($0, "archivebox", "Archive") },
    "unarchive_session": { acting($0, "archivebox", "Unarchive") },
    "list_models": { _ in ToolDisplay(symbol: "list.bullet", verb: "List models") },
    "list_sessions": { _ in ToolDisplay(symbol: "list.bullet", verb: "List sessions") },
    "read_session": { call in
        ToolDisplay(
            symbol: "text.bubble", verb: "Read session", subject: call["session"]?.pretty ?? "",
            note: call["before"] == nil ? "" : "earlier page")
    },
    "rename_session": { call in
        ToolDisplay(symbol: "pencil", verb: "Rename session", subject: call.text("title"))
    },
    "notify_user": { _ in ToolDisplay(symbol: "bell", verb: "Will notify you when this turn ends") },
]

/// A tool that acts on the session its argument `name` names.
private func acting(_ call: Call, _ symbol: String, _ verb: String, on name: String = "name") -> ToolDisplay {
    ToolDisplay(symbol: symbol, verb: verb, subject: call.text(name), bodies: markdown(call.text("message")))
}

let toolNames: Set<String> = Set(tools.keys)

/// Tools whose results only confirm to the agent what the row says.
private let confirming: Set = [
    "send_message", "interrupt_session", "archive_session", "unarchive_session", "rename_session",
    "notify_user",
]

/// The arguments that a call's display shows already, by tool.
private let shownArguments: [String: Set<String>] = [
    "read": ["path"],
    "write": ["path", "content"],
    "edit": ["path", "old_string", "new_string"],
    "glob": ["pattern", "path"],
    "grep": ["pattern", "path", "glob"],
    "show_image": ["path"],
    "web_search": ["query", "domains"],
    "web_fetch": ["url"],
    "shell": ["command", "description"],
    "shell_process": ["action", "description", "text", "close_stdin"],
    "cron": ["action", "schedule", "command", "description"],
    "set_directory": ["directory"],
    "create_session": ["name", "message"],
]
