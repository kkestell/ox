import Foundation

/// A folder that sessions start in.
public struct Workspace: Sendable, Equatable, Identifiable, Codable {
    /// Its absolute path.
    public let path: String
    /// The name the user gave it on this device, if any.
    public internal(set) var name: String?

    init(path: String, name: String? = nil) {
        self.path = path
        self.name = name
    }

    public var id: String { path }
    public var folderName: String { URL(filePath: path).lastPathComponent }
    public var displayName: String { name ?? folderName }
}

/// Every session of `urd`'s, and the workspaces they are in.
public struct Listing: Sendable, Equatable {
    /// By ID.
    public private(set) var sessions: [String: Session] = [:]
    /// The workspaces kept on this device: those the user added or named.
    public internal(set) var kept: [Workspace] = []
    /// Where the user's own sessions started.
    private var homes: Set<String> = []

    /// Every workspace kept or with a session, in no order.
    public var workspaces: [Workspace] {
        kept + homes.subtracting(kept.map(\.path)).map { Workspace(path: $0) }
    }

    public func workspace(_ path: String) -> Workspace? {
        kept.first { $0.path == path } ?? (homes.contains(path) ? Workspace(path: path) : nil)
    }

    /// Whether the workspace at `path` has a session, archived or not.
    func hasSessions(_ path: String) -> Bool { homes.contains(path) }

    mutating func put(_ session: Session) {
        sessions[session.id] = session
        if session.parent == nil { homes.insert(session.origin) }
    }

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
        /// Its agent is idle while its shell commands run.
        case background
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
        if !processStarts.isEmpty { return .background }
        return if case .stopped = state { .parked } else { .idle }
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

    /// Its ID as `urd` numbers it.
    var number: Int { Int(id)! }
}
