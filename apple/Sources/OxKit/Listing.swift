import Foundation

/// A folder that sessions start in.
public struct Workspace: Sendable, Equatable, Identifiable, Decodable {
    /// Its absolute path, with symlinks resolved.
    public let path: String
    /// The name the user gave it, if any.
    public let name: String?

    init(path: String, name: String? = nil) {
        self.path = path
        self.name = name
    }

    public var id: String { path }
    public var folderName: String { URL(filePath: path).lastPathComponent }
    public var displayName: String { name ?? folderName }
}

/// Every session of `oxd`'s, and the workspaces they are in.
public struct Listing: Sendable, Equatable {
    /// By ID.
    public private(set) var sessions: [String: Session] = [:]
    /// In no order. Each of the user's own sessions started in one.
    public internal(set) var workspaces: [Workspace] = []

    public func workspace(_ path: String) -> Workspace? { workspaces.first { $0.path == path } }

    /// Whether the workspace at `path` has a session, archived or not.
    func hasSessions(_ path: String) -> Bool {
        sessions.values.contains { $0.parent == nil && $0.origin == path }
    }

    mutating func put(_ session: Session) { sessions[session.id] = session }

    mutating func remove(_ ids: [String]) { for id in ids { sessions[id] = nil } }

    /// The path of the session's workspace: where its eldest ancestor started, as a child can start
    /// elsewhere.
    public func workspace(of session: Session) -> String {
        session.parent.flatMap { sessions[$0] }.map { workspace(of: $0) } ?? session.origin
    }

    func children(_ id: String) -> [Session] { sessions.values.filter { $0.parent == id } }

    /// The session and every session beneath it.
    func family(_ session: Session) -> [Session] { [session] + children(session.id).flatMap(family) }
}

extension Session {
    /// What a session is doing, as the sidebar tells it.
    public enum Activity: Sendable, Equatable {
        /// It waits for the user to approve a call.
        case waiting
        case running
        /// It has an idle agent, shell commands still running or scheduled jobs.
        case idle
        /// It has no agent. A prompt starts one.
        case parked
    }

    public var activity: Activity {
        if asking { return .waiting }
        switch state {
        case .starting, .working, .interrupting: return .running
        case .ready, .stopping, .stopped: break
        }
        if case .stopped = state, processStarts.isEmpty, jobs.isEmpty { return .parked }
        return .idle
    }

    public var isWorking: Bool { activity == .waiting || activity == .running }

    /// Why its agent ended, if it ended badly.
    public var failure: String? {
        if case .stopped(let failure) = state { failure } else { nil }
    }

    /// The turn under way, which a prompt can steer.
    var work: Int? {
        if case .working(let work) = state { work } else { nil }
    }

    public var label: String { parent != nil ? name : title.isEmpty ? "Untitled Session" : title }

    /// When each of its shell commands still running started.
    public var processStarts: [Date] { processes.filter { !$0.finished }.map(\.startedAt) }

    /// Its ID as `oxd` numbers it.
    var number: Int { Int(id)! }
}
