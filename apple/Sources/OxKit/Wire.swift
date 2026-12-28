import Foundation

// `oxd`'s messages, as `crates/ox-protocol` defines them. Those the apps don't use are left out.

/// The name of a field or a variant, whichever it is.
private struct Name: CodingKey {
    let stringValue: String
    var intValue: Int? { nil }

    init(_ name: String) { stringValue = name }
    init(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

private typealias Fields = KeyedDecodingContainer<Name>

extension KeyedDecodingContainer where Key == Name {
    fileprivate func get<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
        try decode(T.self, forKey: Name(name))
    }

    /// The field, or `nil` if it is null or missing.
    fileprivate func find<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T? {
        try decodeIfPresent(T.self, forKey: Name(name))
    }

    fileprivate func date(_ name: String) throws -> Date {
        Date(timeIntervalSince1970: try get(name, as: Double.self) / 1000)
    }
}

/// A variant as `oxd` writes one: its name alone, or an object from its name to its contents.
private struct Variant {
    let name: String
    private let fields: Fields?

    init(from decoder: any Decoder) throws {
        if let name = try? decoder.singleValueContainer().decode(String.self) {
            self.name = name
            fields = nil
        } else {
            let fields = try decoder.container(keyedBy: Name.self)
            guard let key = fields.allKeys.first else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "no variant"))
            }
            name = key.stringValue
            self.fields = fields
        }
    }

    func contents<T: Decodable>(as type: T.Type = T.self) throws -> T {
        guard let fields else { throw unknown }
        return try fields.get(name)
    }

    func nested() throws -> Fields {
        guard let fields else { throw unknown }
        return try fields.nestedContainer(keyedBy: Name.self, forKey: Name(name))
    }

    var unknown: DecodingError {
        .dataCorrupted(.init(codingPath: fields?.codingPath ?? [], debugDescription: "unexpected variant \(name)"))
    }
}

/// A program that runs agents.
public struct HarnessInfo: Sendable, Equatable, Decodable {
    public let id: String
    public let name: String
}

/// A value a setting can take.
public struct Choice: Sendable, Equatable, Codable {
    public let value: String
    public let name: String

    public init(value: String, name: String) {
        self.value = value
        self.name = name
    }
}

/// A model that a harness offers.
public struct Model: Sendable, Equatable, Decodable {
    /// The value of the setting `model` that picks it.
    public let id: String
    public let name: String
    /// The values the setting `effort` takes on it, or none if it takes no effort.
    public var efforts: [Choice]
}

/// A model the user chose to pick from, with the efforts they chose of it.
public struct HarnessModel: Sendable, Equatable, Codable {
    public let harness: String
    public let id: String
    public let name: String
    public let efforts: [Choice]
}

/// What the user chooses models for: to pick from for a session of their own, or to allow child
/// sessions besides their parent's.
public enum Purpose: String, Sendable, Hashable, CaseIterable, Encodable {
    case sessions, children
}

/// A skill, which the user runs by sending `/`, its name and any arguments.
public struct Skill: Sendable, Equatable, Decodable {
    public let name: String
    /// What it does, empty if it doesn't say.
    public let description: String
    /// The arguments it takes, empty if it doesn't say.
    public let hint: String
}

/// A setting as a session's agent reports it.
public struct Setting: Sendable, Equatable, Decodable {
    public let id: String
    public let value: String
    public let choices: [Choice]
}

/// How a process ended.
public enum Exit: Sendable, Equatable, Decodable {
    case code(Int)
    case signal(Int)

    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "code": self = .code(try variant.contents())
        case "signal": self = .signal(try variant.contents())
        default: throw variant.unknown
        }
    }
}

/// A shell command of a session's.
public struct ShellProcess: Sendable, Equatable, Identifiable, Decodable {
    public enum State: Sendable, Equatable {
        /// Its call waits for it.
        case waiting
        case background
        case stopping
        /// `stopped` is whether it was asked to stop.
        case ended(Exit, stopped: Bool, at: Date)
    }

    public let id: String
    public let command: String
    public let description: String
    public let startedAt: Date
    public let state: State

    public init(id: String, command: String, description: String, startedAt: Date, state: State) {
        self.id = id
        self.command = command
        self.description = description
        self.startedAt = startedAt
        self.state = state
    }

    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        id = try fields.get("id")
        command = try fields.get("command")
        description = try fields.get("description")
        startedAt = try fields.date("started")
        state = try fields.get("state")
    }
}

extension ShellProcess.State: Decodable {
    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "waiting": self = .waiting
        case "background": self = .background
        case "stopping": self = .stopping
        case "ended":
            let end = try variant.nested()
            self = .ended(try end.get("exit"), stopped: try end.get("stopped"), at: try end.date("at"))
        default: throw variant.unknown
        }
    }
}

/// A command that a session's agent scheduled.
public struct Job: Sendable, Equatable, Identifiable, Decodable {
    /// A run that has ended.
    public struct Run: Sendable, Equatable {
        public let at: Date
        public let exit: Exit
    }

    public let id: Int
    public let description: String
    public let command: String
    /// The five fields of cron.
    public let schedule: String
    /// When that next comes. The job doesn't run then if it holds.
    public let next: Date
    /// Whether a run is under way.
    public let running: Bool
    /// Its last run, if one has ended.
    public let last: Run?

    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        id = try fields.get("id")
        description = try fields.get("description")
        command = try fields.get("command")
        schedule = try fields.get("schedule")
        next = try fields.date("next")
        running = try fields.find("running", as: Double.self) != nil
        last = try fields.find("last")
    }
}

extension Job.Run: Decodable {
    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        at = try fields.date("at")
        exit = try fields.get("exit")
    }
}

/// When a session's tool calls need the user's approval.
public enum ApprovalMode: String, Sendable, Codable, CaseIterable {
    case manual, yolo

    public var name: String {
        switch self {
        case .manual: "Manual"
        case .yolo: "YOLO"
        }
    }
}

/// One of `oxd`'s sessions.
public struct Session: Sendable, Equatable, Identifiable {
    public enum State: Sendable, Equatable {
        case starting
        case ready
        case stopping
        case working(Int)
        case interrupting(Int)
        /// `failure` is why its agent ended, if it ended badly.
        case stopped(failure: String?)
    }

    /// `oxd`'s ID in decimal. IDs only grow, so a later session has a higher one.
    public let id: String
    /// The session that started it, if one did.
    public let parent: String?
    /// Permanent, and unique among its parent's children.
    public let name: String
    /// Where it started.
    public let origin: String
    /// Where its tools work: its origin until its agent moves it.
    public let directory: String
    public let harness: String
    /// Empty before its first prompt.
    public let title: String
    public let settings: [Setting]
    /// The values the user chose since for the settings with these IDs, which its agent applies once
    /// idle.
    public let pending: [String: String]
    /// Why its agent didn't apply a choice, until the next one.
    public let refused: String?
    public let archived: Bool
    /// Whether the user stopped it and has not prompted it since, which holds its jobs.
    public let paused: Bool
    public let mode: ApprovalMode
    /// Whether one of its tool calls waits for approval.
    public let asking: Bool
    /// The ID of what the user has yet to see, if anything.
    public let unread: String?
    /// In the order they started.
    public let processes: [ShellProcess]
    /// In the order they were created.
    public let jobs: [Job]
    public let state: State
}

extension Session: Decodable {
    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        id = String(try fields.get("id", as: Int.self))
        parent = try fields.find("parent", as: Int.self).map { String($0) }
        name = try fields.get("name")
        origin = try fields.get("origin")
        directory = try fields.get("directory")
        harness = try fields.get("harness")
        title = try fields.get("title")
        settings = try fields.get("settings")
        pending = try fields.get("pending")
        refused = try fields.find("refused")
        archived = try fields.get("archived")
        paused = try fields.get("paused")
        mode = try fields.get("mode")
        asking = try fields.get("asking")
        unread = try fields.find("unread")
        processes = try fields.get("processes")
        jobs = try fields.get("jobs")
        state = try fields.get("state")
    }
}

extension Session.State: Decodable {
    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "Starting": self = .starting
        case "Ready": self = .ready
        case "Stopping": self = .stopping
        case "Working": self = .working(try variant.nested().get("work"))
        case "Interrupting": self = .interrupting(try variant.contents())
        case "Stopped": self = .stopped(failure: try variant.contents(as: Stop.self).failure)
        default: throw variant.unknown
        }
    }

    /// Why a session's agent isn't running.
    private struct Stop: Decodable {
        let failure: String?

        init(from decoder: any Decoder) throws {
            let variant = try Variant(from: decoder)
            switch variant.name {
            case "Parked", "Interrupted": failure = nil
            case "Failed": failure = try variant.contents()
            case "Exited":
                switch try variant.contents(as: Exit.self) {
                case .code(let code): failure = "The agent exited with code \(code)."
                case .signal(let signal): failure = "The agent was ended by signal \(signal)."
                }
            default: throw variant.unknown
            }
        }
    }
}

/// An open pull request that concerns one of the user's GitHub accounts.
public struct PullRequest: Sendable, Equatable, Decodable {
    /// What it waits on, the most pressing first. Only `waiting` needs nothing of the user.
    public enum Group: String, Sendable, CaseIterable, Decodable {
        case fix, replies, merge, review, waiting
    }

    /// Its address, which with the account names it.
    public let url: String
    public let title: String
    /// The login of the account that opened it.
    public let author: String
    /// The login of the user's account that it concerns.
    public let account: String
    public let group: Group
    /// Why it is in the group, in a few words, unless the group says it all.
    public let reason: String?
    /// The session it belongs to, if one does, which can be archived: the one whose agent opened
    /// it or that the user started for it.
    public let session: String?
    /// The workspace to start a session for it in: one with a clone of its repository, if any has.
    public let workspace: String?

    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        url = try fields.get("url")
        title = try fields.get("title")
        author = try fields.get("author")
        account = try fields.get("account")
        group = try fields.get("group")
        reason = try fields.find("reason")
        session = try fields.find("session", as: Int.self).map(String.init)
        workspace = try fields.find("workspace")
    }
}

/// The pull requests that concern the user.
public struct PullRequests: Sendable, Equatable {
    /// By group, and then the most pressing first.
    public let pulls: [PullRequest]
    /// Why some may be missing or out of date.
    public let problems: [String]
}

/// How much of a subscription is used, as its provider last told an agent.
public struct Usage: Sendable, Equatable, Decodable {
    /// The harness that runs on the subscription.
    public let harness: String
    /// What the IDs of the models it pays for begin with.
    public let models: String
    /// The shortest first.
    public let limits: [UsageLimit]
}

/// One limit of a subscription.
public struct UsageLimit: Sendable, Equatable, Decodable {
    /// How long it counts use before it resets.
    public let seconds: Int
    public let usedPercent: Double
    public let resetsAt: Date

    public init(seconds: Int, usedPercent: Double, resetsAt: Date) {
        self.seconds = seconds
        self.usedPercent = usedPercent
        self.resetsAt = resetsAt
    }

    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        seconds = try fields.get("seconds")
        usedPercent = try fields.get("used")
        resetsAt = try fields.date("resets")
    }
}

/// An image `oxd` stores, whose contents `Request.readImage` gets.
private struct ImageRef: Decodable {
    let id: String
}

/// A message to an agent.
public struct Message: Sendable, Equatable, Decodable {
    public enum Author: Sendable, Equatable {
        case user
        /// Ox itself.
        case ox
        /// A parent or child, by its name.
        case session(String)
        /// Ox, telling of the end of a shell command. `stopped` is whether it was asked to stop.
        case command(description: String, exit: Exit, stopped: Bool)
        /// Ox, telling what a run of a scheduled job printed, or without an `exit`, why it deleted
        /// the job.
        case job(description: String, exit: Exit?)
        /// Ox, telling of news of the pull request at an address.
        case pullRequest(url: String)
    }

    public let from: Author
    public let text: String
    /// The IDs of its images.
    public let images: [String]

    public init(from: Author, text: String, images: [String] = []) {
        self.from = from
        self.text = text
        self.images = images
    }

    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        from = try fields.get("from")
        text = try fields.get("text")
        images = try fields.get("images", as: [ImageRef].self).map(\.id)
    }
}

extension Message.Author: Decodable {
    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "User": self = .user
        case "Ox": self = .ox
        case "Session": self = .session(try variant.contents())
        case "Command":
            let end = try variant.nested()
            self = .command(
                description: try end.get("description"), exit: try end.get("exit"), stopped: try end.get("stopped"))
        case "Job":
            let job = try variant.nested()
            self = .job(description: try job.get("description"), exit: try job.find("exit"))
        case "PullRequest": self = .pullRequest(url: try variant.nested().get("url"))
        default: throw variant.unknown
        }
    }
}

/// A message that an agent has yet to take.
public struct Prompt: Sendable, Equatable, Identifiable, Decodable {
    public let id: Int
    public let message: Message
    /// Whether it waits to begin a turn of its own. The agent takes any other as soon as it can.
    public let queued: Bool
}

/// A tool call waiting for the user's approval.
public struct Approval: Sendable, Equatable, Identifiable, Decodable {
    public let id: String
    /// The ID of its item in the turn under way, which can come later.
    public let call: String
    public let tool: String
    /// The file or directory it would use, with symlinks resolved.
    public let path: String
    public let arguments: JSONValue

    public init(id: String, call: String, tool: String, path: String, arguments: JSONValue) {
        self.id = id
        self.call = call
        self.tool = tool
        self.path = path
        self.arguments = arguments
    }
}

/// An item of a conversation.
public enum Item: Sendable, Equatable {
    public enum CallStatus: String, Sendable, Decodable {
        case pending = "Pending"
        case running = "Running"
        case succeeded = "Succeeded"
        case failed = "Failed"
        case notRun = "NotRun"
        case unknown = "Unknown"
    }

    public enum Outcome: Sendable, Equatable {
        case completed, interrupted, truncated
        case failed(String)
    }

    case message(Message)
    case text(String, thinking: Bool, complete: Bool)
    /// `id` is unique within the call's turn. `result` holds what the agent got,
    /// but is empty for successful calls with recorded output.
    case tool(id: String, name: String, arguments: JSONValue, status: CallStatus, result: [JSONValue])
    /// The end of a turn.
    case outcome(Outcome)
}

extension Item: Decodable {
    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "Message": self = .message(try variant.contents())
        case "Text":
            let text = try variant.nested()
            self = .text(try text.get("text"), thinking: try text.get("thinking"), complete: try text.get("complete"))
        case "Tool":
            let tool = try variant.nested()
            self = .tool(
                id: try tool.get("id"), name: try tool.get("name"), arguments: try tool.find("arguments") ?? .null,
                status: try tool.get("status"), result: try tool.get("result"))
        case "Outcome": self = .outcome(try variant.contents())
        default: throw variant.unknown
        }
    }
}

extension Item.Outcome: Decodable {
    public init(from decoder: any Decoder) throws {
        let variant = try Variant(from: decoder)
        switch variant.name {
        case "Completed": self = .completed
        case "Interrupted": self = .interrupted
        case "Truncated": self = .truncated
        case "Failed": self = .failed(try variant.contents())
        default: throw variant.unknown
        }
    }
}

/// What a tool call did.
public enum Output: Sendable, Equatable {
    /// A line that a search found.
    public struct Match: Sendable, Equatable, Decodable {
        public let path: String
        public let line: Int
        public let text: String
    }

    /// A page that a web search found.
    public struct Page: Sendable, Equatable, Decodable {
        public let url: String
        public let title: String
        public let excerpt: String
    }

    /// `first` is the number of the first line, from 1.
    case read(first: Int, lines: [String])
    case written(path: String)
    /// `before` and `after` are the whole lines around the text replaced, from the line numbered
    /// `line`.
    case edited(path: String, line: Int, before: String, after: String)
    /// `skipped` is why part wasn't searched, if any wasn't.
    case files([String], skipped: String?)
    case matches([Match], skipped: String?)
    /// The agent saw an image.
    case viewed(image: String)
    /// The user was shown an image.
    case shown(image: String, caption: String)
    case pages([Page])
    case fetched(url: String, text: String)
    /// A shell command as its call returned.
    case ran(ShellProcess, printed: String)
    case checked(ShellProcess, printed: String)
    case commands([ShellProcess])
    case sent(description: String)
    case stopping(description: String)
    case scheduled
    case jobs([Job])
    case unscheduled(description: String)
    case moved(directory: String)
    case started(session: String)
}

extension Output: Decodable {
    public init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        let type: String = try fields.get("type")
        switch type {
        case "read": self = .read(first: try fields.get("first"), lines: try fields.get("lines"))
        case "written": self = .written(path: try fields.get("path"))
        case "edited":
            self = .edited(
                path: try fields.get("path"), line: try fields.get("line"), before: try fields.get("before"),
                after: try fields.get("after"))
        case "files": self = .files(try fields.get("paths"), skipped: try fields.find("skipped"))
        case "matches": self = .matches(try fields.get("matches"), skipped: try fields.find("skipped"))
        case "viewed": self = .viewed(image: try fields.get("image", as: ImageRef.self).id)
        case "shown":
            self = .shown(image: try fields.get("image", as: ImageRef.self).id, caption: try fields.get("caption"))
        case "pages": self = .pages(try fields.get("pages"))
        case "fetched": self = .fetched(url: try fields.get("url"), text: try fields.get("text"))
        case "ran": self = .ran(try fields.get("process"), printed: try fields.get("printed"))
        case "checked": self = .checked(try fields.get("process"), printed: try fields.get("printed"))
        case "commands": self = .commands(try fields.get("processes"))
        case "sent": self = .sent(description: try fields.get("description"))
        case "stopping": self = .stopping(description: try fields.get("description"))
        case "scheduled": self = .scheduled
        case "jobs": self = .jobs(try fields.get("jobs"))
        case "unscheduled": self = .unscheduled(description: try fields.get("description"))
        case "moved": self = .moved(directory: try fields.get("directory"))
        case "started": self = .started(session: String(try fields.get("session", as: Int.self)))
        default:
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath, debugDescription: "unexpected output \(type)"))
        }
    }
}

/// What names a call in its session: its turn, from 1, and its ID, which agents can use again in
/// another turn.
public struct CallKey: Hashable, Sendable {
    public let work: Int
    public let call: String

    public init(work: Int, call: String) {
        self.work = work
        self.call = call
    }
}

/// How much of a conversation to read: its newest items and then every change, or `count` of those
/// before a position as they are.
public enum Span: Sendable, Equatable {
    case newest(Int)
    case earlier(before: Int, count: Int)
}

/// A Git repository.
public struct Repository: Sendable, Equatable, Decodable {
    /// Its Git directory, which tells it from others.
    public let id: String
    /// Its default branch, which work merges into, if it has one.
    public let base: String?
    /// None once the repository is gone.
    public let checkouts: [Checkout]
}

/// A directory that a repository's files are checked out in.
public struct Checkout: Sendable, Equatable, Decodable {
    /// The directory, with symlinks resolved.
    public let path: String
    /// Its branch or, if it is on none, the short ID of its commit.
    public let head: String
    /// Whether it has uncommitted changes, untracked files among them.
    public let changed: Bool
    /// How many of its commits are not in the default branch.
    public let unmerged: Int
}

/// What a checkout is compared with.
public enum Comparison: String, Sendable, Encodable {
    /// Its files as they are, with its last commit.
    case uncommitted
    /// Its last commit, with where it left the default branch.
    case branch
}

/// A file that differs.
public struct ChangedFile: Sendable, Equatable, Decodable {
    public enum Change: String, Sendable, Decodable {
        case added, deleted, modified
    }

    /// How many lines differ.
    public struct Lines: Sendable, Equatable, Decodable {
        public let added: Int
        public let removed: Int
    }

    /// Its path from the top of the checkout.
    public let path: String
    /// The path it had before, if it moved.
    public let from: String?
    public let change: Change
    /// `nil` if it is binary.
    public let lines: Lines?
}

/// How a file differs.
public struct FileDiff: Sendable, Equatable, Decodable {
    /// Lines in a row, some of which differ.
    public struct Hunk: Sendable, Equatable, Decodable {
        /// The number of its first line in the file as it was, from 1.
        public let old: Int
        /// The number of its first line in the file as it is, from 1.
        public let new: Int
        /// Each line after ` ` if both have it, `-` if only the file as it was does, or `+` if only
        /// the file as it is does.
        let lines: [String]
    }

    /// None if no line differs or the file is binary.
    public let hunks: [Hunk]
    /// Whether it is too long and its end is left out.
    public let cut: Bool
}

/// What a folder has.
public struct FolderEntry: Sendable, Hashable, Decodable {
    public let name: String
    public let folder: Bool
}

/// What the user picked for a new session.
public struct SessionStart: Sendable, Equatable {
    public let directory: String
    public let harness: String
    /// Values by setting ID, over the harness's own.
    public let settings: [String: String]
    public let mode: ApprovalMode
    public let text: String
    public let images: [Data]
    /// The address of the pull request it is for, if any.
    public let pull: String?
}

/// A request of `oxd`.
public enum Request: Sendable, Equatable {
    case listHarnesses
    case listModels(harness: String)
    case listSkills(directory: String)
    case readChosenModels(Purpose)
    case chooseModels(Purpose, [HarnessModel])
    case readPairing
    case unpairDevices
    case readSearchKey
    /// Replaces the user's key for Brave Search, once a search with it works.
    case saveSearchKey(String)
    case removeSearchKey
    case readMcpServers
    /// Adds a server, or replaces one, once it starts and lists its tools.
    case saveMcpServer(McpServerDraft, replacing: String?)
    case switchMcpServer(String, on: Bool)
    case removeMcpServer(String)
    case watchSessions
    /// Has `oxd` look at GitHub now.
    case refreshPullRequests
    /// Adds the directory at an absolute path, unless it is a workspace already.
    case addWorkspace(String)
    case renameWorkspace(String, name: String?)
    /// Refused while a session of the user's, archived or not, started there.
    case removeWorkspace(String)
    case openConversation(session: String, Span)
    case startSession(SessionStart)
    case send(session: String, text: String, images: [Data], queued: Bool)
    case editPrompt(session: String, prompt: Int, text: String, images: [Data])
    case removePrompt(session: String, prompt: Int)
    case readImage(String)
    case configure(session: String, setting: String, value: String)
    case setMode(session: String, ApprovalMode)
    case allow(session: String, approval: String)
    case deny(session: String, approval: String, reason: String)
    case markRead(session: String, unread: String)
    case stopProcess(session: String, process: String)
    case deleteJob(session: String, job: Int)
    case interrupt(session: String, work: Int)
    case archive(session: String, Bool)
    /// Its children go too. Refused when archiving is.
    case delete(session: String)
    case watchRepositories
    /// Looks again at the repositories the directories are in.
    case refreshRepositories(directories: [String])
    case listChanges(checkout: String, Comparison)
    case readDiff(checkout: String, Comparison, path: String, from: String?)
    case listFolder(String)
    /// Answered with `text` or `image`.
    case readFile(String)

    /// The request as a line with the ID its responses will carry.
    func line(id: RequestID) -> Data {
        // A request holds only numbers, strings and data, which always encode.
        try! JSONEncoder().encode(Line(id: id, request: self)) + [0x0A]
    }
}

private struct Line: Encodable {
    let id: RequestID
    let request: Request

    func encode(to encoder: any Encoder) throws {
        var fields = encoder.container(keyedBy: Name.self)
        func set(_ name: String, _ value: some Encodable) throws { try fields.encode(value, forKey: Name(name)) }
        func open(_ type: String, _ session: String? = nil) throws {
            try set("type", type)
            if let session { try set("session", Int(session)) }
        }
        func git(_ request: String) throws {
            try open("git")
            try set("request", request)
        }
        func workspace(_ request: String) throws {
            try open("workspace")
            try set("request", request)
        }
        func servers(_ request: String) throws {
            try open("mcp_servers")
            try set("request", request)
        }
        func files(_ request: String, _ path: String) throws {
            try open("files")
            try set("request", request)
            try set("path", path)
        }
        try set("id", id.value)
        switch request {
        case .listHarnesses: try open("list_harnesses")
        case .listModels(let harness):
            try open("list_models")
            try set("harness", harness)
        case .listSkills(let directory):
            try open("list_skills")
            try set("directory", directory)
        case .readChosenModels(let purpose):
            try open("read_chosen_models")
            try set("purpose", purpose)
        case .chooseModels(let purpose, let models):
            try open("choose_models")
            try set("purpose", purpose)
            try set("models", models)
        case .readPairing: try open("read_pairing")
        case .unpairDevices: try open("unpair_devices")
        case .readSearchKey: try open("read_search_key")
        case .saveSearchKey(let key):
            try open("save_search_key")
            try set("key", key)
        case .removeSearchKey: try open("remove_search_key")
        case .readMcpServers: try servers("read")
        case .saveMcpServer(let server, let replaced):
            try servers("save")
            try set("replaces", replaced)
            try set("server", server)
        case .switchMcpServer(let name, let on):
            try servers("switch")
            try set("name", name)
            try set("on", on)
        case .removeMcpServer(let name):
            try servers("remove")
            try set("name", name)
        case .watchSessions: try open("watch_sessions")
        case .refreshPullRequests: try open("refresh_pull_requests")
        case .addWorkspace(let path):
            try workspace("add")
            try set("path", path)
        case .renameWorkspace(let path, let name):
            try workspace("rename")
            try set("path", path)
            try set("name", name)
        case .removeWorkspace(let path):
            try workspace("remove")
            try set("path", path)
        case .openConversation(let session, .newest(let count)):
            try open("open_conversation", session)
            try set("span", ["newest": count])
        case .openConversation(let session, .earlier(let before, let count)):
            try open("open_conversation", session)
            try set("span", ["earlier": ["before": before, "count": count]])
        case .startSession(let start):
            try open("start_session")
            try set("directory", start.directory)
            try set("harness", start.harness)
            try set("settings", start.settings)
            try set("mode", start.mode)
            try set("text", start.text)
            try set("images", start.images)
            if let pull = start.pull { try set("pull", pull) }
        case .send(let session, let text, let images, let queued):
            try open("send", session)
            try set("text", text)
            try set("images", images)
            try set("queued", queued)
        case .editPrompt(let session, let prompt, let text, let images):
            try open("edit_prompt", session)
            try set("prompt", prompt)
            try set("text", text)
            try set("images", images)
        case .removePrompt(let session, let prompt):
            try open("remove_prompt", session)
            try set("prompt", prompt)
        case .readImage(let image):
            try open("read_image")
            try set("image", image)
        case .configure(let session, let setting, let value):
            try open("configure", session)
            try set("setting", setting)
            try set("value", value)
        case .setMode(let session, let mode):
            try open("set_approval_mode", session)
            try set("mode", mode)
        case .allow(let session, let approval):
            try open("answer_approval", session)
            try set("approval", approval)
            try set("decision", "allow")
        case .deny(let session, let approval, let reason):
            try open("answer_approval", session)
            try set("approval", approval)
            try set("decision", ["deny": ["reason": reason]])
        case .markRead(let session, let unread):
            try open("mark_read", session)
            try set("unread", unread)
        case .stopProcess(let session, let process):
            try open("stop_process", session)
            try set("process", process)
        case .deleteJob(let session, let job):
            try open("delete_job", session)
            try set("job", job)
        case .interrupt(let session, let work):
            try open("interrupt", session)
            try set("work", work)
        case .archive(let session, let archived):
            try open("archive_session", session)
            try set("archived", archived)
        case .delete(let session): try open("delete_session", session)
        case .watchRepositories: try git("watch")
        case .refreshRepositories(let directories):
            try git("refresh")
            try set("directories", directories)
        case .listChanges(let checkout, let comparison):
            try git("list_changes")
            try set("directory", checkout)
            try set("comparison", comparison)
        case .readDiff(let checkout, let comparison, let path, let from):
            try git("read_diff")
            try set("directory", checkout)
            try set("comparison", comparison)
            try set("path", path)
            try set("from", from)
        case .listFolder(let path): try files("list", path)
        case .readFile(let path): try files("read", path)
        }
    }
}

/// What names a request on its connection. Every response carries the ID of its request.
public struct RequestID: Hashable, Sendable {
    let value: Int
}

/// A response of `oxd`.
public enum Response: Sendable, Equatable {
    case harnesses([HarnessInfo])
    case models([Model])
    case skills([Skill])
    case chosenModels([HarnessModel])
    case pairing(DevicePairing)
    /// Whether the user has a key for Brave Search.
    case searchKey(saved: Bool)
    /// The user's MCP servers, by name.
    case mcpServers([McpServer])
    /// A new or changed session.
    case session(Session)
    /// These sessions were deleted for good.
    case sessionsDeleted([String])
    /// Replaces the workspaces.
    case workspaces([Workspace])
    /// The path of the workspace added, or already there.
    case workspace(String)
    /// Replaces what was said of the same harness and models.
    case usage(Usage)
    /// Replaces those told before. Told once `oxd` has looked at GitHub.
    case pullRequests(PullRequests)
    /// The end of what a watch or a conversation begins with.
    case snapshotEnd
    /// A new or changed item, built here so that isn't left to the main actor.
    case entry(Entry)
    case append(position: Int, text: String, complete: Bool)
    /// Replaces the messages waiting, oldest first.
    case waiting([Prompt])
    case image(Data)
    /// Replaces the approvals, oldest first.
    case approvals([Approval])
    /// What a call did, which can come before its item.
    case called(CallKey, Output)
    case sessionStarted(String)
    /// Replaces what was said of the same repository. `scan` grows each time `oxd` looks at one, as
    /// files that had changes may have others.
    case repository(Repository, scan: Int)
    /// By path.
    case changes([ChangedFile])
    case diff(FileDiff)
    /// In no order.
    case folder([FolderEntry])
    case text(String)
    case accepted
    case failure(String)
}

/// A line from `oxd`: a response and the ID of its request.
struct ResponseLine: Decodable {
    let id: RequestID
    let response: Response

    init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: Name.self)
        id = RequestID(value: try fields.get("id"))
        let type: String = try fields.get("type")
        response =
            switch type {
            case "harnesses": .harnesses(try fields.get("harnesses"))
            case "models": .models(try fields.get("models"))
            case "skills": .skills(try fields.get("skills"))
            case "harness_models": .chosenModels(try fields.get("models"))
            case "pairing": .pairing(DevicePairing(code: try fields.find("code")))
            case "search_key": .searchKey(saved: try fields.get("saved"))
            case "mcp_servers": .mcpServers(try fields.get("servers"))
            case "session": .session(try fields.get("session"))
            case "sessions_deleted": .sessionsDeleted(try fields.get("sessions", as: [Int].self).map(String.init))
            case "workspaces": .workspaces(try fields.get("workspaces"))
            case "workspace": .workspace(try fields.get("path"))
            case "usage": .usage(try fields.get("usage"))
            case "pull_requests":
                .pullRequests(PullRequests(pulls: try fields.get("pulls"), problems: try fields.get("problems")))
            case "snapshot_end": .snapshotEnd
            case "item":
                .entry(Entry(position: try fields.get("position"), work: try fields.get("work"), try fields.get("item")))
            case "append":
                .append(
                    position: try fields.get("position"), text: try fields.get("text"),
                    complete: try fields.get("complete"))
            case "waiting": .waiting(try fields.get("prompts"))
            case "image": .image(try fields.get("data"))
            case "approvals": .approvals(try fields.get("approvals"))
            case "called":
                .called(CallKey(work: try fields.get("work"), call: try fields.get("call")), try fields.get("output"))
            case "session_started": .sessionStarted(String(try fields.get("session", as: Int.self)))
            case "repository": .repository(try fields.get("repository"), scan: try fields.get("scan"))
            case "changes": .changes(try fields.get("files"))
            case "diff": .diff(try fields.get("diff"))
            case "folder": .folder(try fields.get("entries"))
            case "text": .text(try fields.get("text"))
            case "accepted": .accepted
            case "error": .failure(try fields.get("message"))
            default:
                throw DecodingError.dataCorrupted(
                    .init(codingPath: decoder.codingPath, debugDescription: "unexpected response \(type)"))
            }
    }
}

/// What a connection hands its reader.
public enum Inbound: Sendable {
    case response(RequestID, Response)
    /// The connection ended, for the reason given.
    case closed(String)
}
