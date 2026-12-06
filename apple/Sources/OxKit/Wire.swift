import Foundation
import UniformTypeIdentifiers

// The types of oxd's protocol the app reads, decoded with the protocol's
// snake_case names. See docs/protocol.md.

public struct RequestID: Hashable, Sendable {
    public let value: Int
}

// Request is a request the app sends: each one's reply is decoded by its kind.
public enum Request: Sendable {
    case workspaceList
    case harnessList
    case skillList
    case iphoneAddresses
    case openRouterGet
    case openRouterSet(String)
    case openRouterClear
    case sessionGet(String)
    // sessionSend's images are each image's bytes, sent as base64.
    case sessionSend(String, text: String, images: [Data])
    case sessionConfigure(String, SettingsPatch)
    case sessionInterrupt(String)
    case sessionApprove(String, requestID: String, ApprovalResponse)
    case workspaceCreate(path: String)
    case workspaceRemove(String)
    case workspaceGet(String)
    case sessionCreate(Creation)
    // sessionArchive's discardChanges removes a worktree's folder without
    // Delete's checks; it is sent only when true.
    case sessionArchive(String, discardChanges: Bool)
    case sessionUnarchive(String)
    case sessionPin(String)
    case sessionUnpin(String)
    // sessionMarkRead marks the session read through the history position
    // of its latest unread turn that the user has seen.
    case sessionMarkRead(String, through: Int64)
    case sessionDestroy(String)
    case sessionImage(String, imageID: String)
    // sessionListFolder and sessionReadFile take a path relative to the
    // session's directory, empty for the directory itself.
    case sessionListFolder(String, path: String)
    case sessionReadFile(String, path: String)
    case sessionListChanges(String)

    var kind: ReplyKind {
        switch self {
        case .workspaceList: .workspaceList
        case .harnessList: .harnessList
        case .skillList: .skillList
        case .iphoneAddresses: .iphoneAddresses
        case .openRouterGet: .openRouter
        case .sessionGet: .sessionGet
        case .workspaceGet: .repository
        case .sessionCreate: .created
        case .sessionImage: .image
        case .sessionListFolder: .folder
        case .sessionReadFile: .file
        case .sessionListChanges: .changes
        case .sessionSend: .sent
        case .workspaceCreate: .workspace
        case .sessionConfigure, .sessionInterrupt, .sessionApprove, .workspaceRemove,
            .sessionArchive, .sessionUnarchive, .sessionPin, .sessionUnpin, .sessionMarkRead, .sessionDestroy, .openRouterSet, .openRouterClear:
            .done
        }
    }

    func line(id: RequestID) -> Data {
        let method: String
        let params: [String: JSONValue]
        switch self {
        case .workspaceList:
            (method, params) = ("workspace/list", [:])
        case .harnessList:
            (method, params) = ("harness/list", [:])
        case .skillList:
            (method, params) = ("skill/list", [:])
        case .iphoneAddresses:
            (method, params) = ("iphone/addresses", [:])
        case .openRouterGet:
            (method, params) = ("openrouter/get", [:])
        case .openRouterSet(let key):
            (method, params) = ("openrouter/set", ["key": .string(key)])
        case .openRouterClear:
            (method, params) = ("openrouter/clear", [:])
        case .sessionGet(let sessionID):
            (method, params) = ("session/get", ["session_id": .string(sessionID)])
        case .sessionSend(let sessionID, let text, let images):
            var send = promptParams(text: text, images: images)
            send["session_id"] = .string(sessionID)
            (method, params) = ("session/send", send)
        case .sessionConfigure(let sessionID, let patch):
            (method, params) = ("session/configure", ["session_id": .string(sessionID), patch.field.rawValue: .string(patch.value)])
        case .sessionInterrupt(let sessionID):
            (method, params) = ("session/interrupt", ["session_id": .string(sessionID)])
        case .sessionApprove(let sessionID, let requestID, let response):
            (method, params) = (
                "session/approve",
                ["session_id": .string(sessionID), "request_id": .string(requestID), "response": response.value]
            )
        case .workspaceCreate(let path):
            (method, params) = ("workspace/create", ["path": .string(path)])
        case .workspaceRemove(let workspaceID):
            (method, params) = ("workspace/remove", ["workspace_id": .string(workspaceID)])
        case .workspaceGet(let workspaceID):
            (method, params) = ("workspace/get", ["workspace_id": .string(workspaceID)])
        case .sessionCreate(let creation):
            (method, params) = ("session/create", creation.params)
        case .sessionArchive(let sessionID, let discardChanges):
            var archive: [String: JSONValue] = ["session_id": .string(sessionID)]
            if discardChanges { archive["discard_changes"] = .bool(true) }
            (method, params) = ("session/archive", archive)
        case .sessionUnarchive(let sessionID):
            (method, params) = ("session/unarchive", ["session_id": .string(sessionID)])
        case .sessionPin(let sessionID):
            (method, params) = ("session/pin", ["session_id": .string(sessionID)])
        case .sessionUnpin(let sessionID):
            (method, params) = ("session/unpin", ["session_id": .string(sessionID)])
        case .sessionMarkRead(let sessionID, let through):
            (method, params) = ("session/mark_read", ["session_id": .string(sessionID), "through": .number(Decimal(through))])
        case .sessionDestroy(let sessionID):
            (method, params) = ("session/destroy", ["session_id": .string(sessionID)])
        case .sessionImage(let sessionID, let imageID):
            (method, params) = ("session/image", ["session_id": .string(sessionID), "image_id": .string(imageID)])
        case .sessionListFolder(let sessionID, let path):
            (method, params) = ("session/list_folder", ["session_id": .string(sessionID), "path": .string(path)])
        case .sessionReadFile(let sessionID, let path):
            (method, params) = ("session/read_file", ["session_id": .string(sessionID), "path": .string(path)])
        case .sessionListChanges(let sessionID):
            (method, params) = ("session/list_changes", ["session_id": .string(sessionID)])
        }
        var line = try! JSONEncoder().encode(Envelope(id: id.value, method: method, params: params))
        line.append(0x0A)
        return line
    }

    private struct Envelope: Encodable {
        let jsonrpc = "2.0"
        let id: Int
        let method: String
        let params: [String: JSONValue]
    }
}

// promptParams are a prompt's fields as session/send and session/create take
// them. Images are sent as base64, and only when there are any.
func promptParams(text: String, images: [Data]) -> [String: JSONValue] {
    var params: [String: JSONValue] = ["text": .string(text)]
    if !images.isEmpty { params["images"] = .array(images.map { .string($0.base64EncodedString()) }) }
    return params
}

// Creation is a session/create: the workspace, the settings, and the first
// prompt. An empty effort is left out, and worktree is sent only when true.
public struct Creation: Sendable, Equatable {
    public let workspaceID: String
    public let harness: String
    public let model: String
    public let effort: String
    public let permissionMode: String
    public let worktree: Bool
    public let prompt: Outgoing

    var params: [String: JSONValue] {
        var params = promptParams(text: prompt.text, images: prompt.images.map(\.data))
        params["workspace_id"] = .string(workspaceID)
        params["harness"] = .string(harness)
        params["model"] = .string(model)
        params["permission_mode"] = .string(permissionMode)
        if !effort.isEmpty { params["effort"] = .string(effort) }
        if worktree { params["worktree"] = .bool(true) }
        return params
    }
}

// ApprovalResponse is the answer to an approval: allow with the input to run
// the tool with, or deny with the message Claude reads.
public enum ApprovalResponse: Sendable, Equatable {
    case allow(updatedInput: JSONValue)
    case deny(message: String)

    var value: JSONValue {
        switch self {
        case .allow(let input): .object(["behavior": .string("allow"), "updatedInput": input])
        case .deny(let message): .object(["behavior": .string("deny"), "message": .string(message)])
        }
    }
}

// Approval is a tool call waiting for the user's answer.
public struct Approval: Sendable, Equatable, Identifiable, Decodable {
    public let id: String
    public let tool: String
    public let input: [String: JSONValue]
    // toolUseID is the tool call the approval is for. A subagent's call
    // carries the subagent tool's ID, which no top-level row has.
    public let toolUseID: String?

    public init(id: String, tool: String, input: [String: JSONValue], toolUseID: String? = nil) {
        self.id = id
        self.tool = tool
        self.input = input
        self.toolUseID = toolUseID
    }

    private struct Call: Decodable {
        let tool: String
        let input: [String: JSONValue]
        let toolUseID: String?
        enum CodingKeys: String, CodingKey {
            case tool = "tool_name"
            case input
            case toolUseID = "tool_use_id"
        }
    }

    enum CodingKeys: String, CodingKey {
        case id = "request_id"
        case request
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        let call = try c.decode(Call.self, forKey: .request)
        tool = call.tool
        input = call.input
        toolUseID = call.toolUseID
    }
}

public enum ReplyKind: Sendable {
    case workspaceList
    case harnessList
    case skillList
    case iphoneAddresses
    case openRouter
    case sessionGet
    case sent
    case created
    case repository
    case workspace
    case image
    case folder
    case file
    case changes
    // done is the reply of a request with no result to read.
    case done
}

// Reply is a request's result, decoded by the connection's reader.
public enum Reply: Sendable {
    case listing(Listing)
    case transcript(Transcript)
    case catalog(Catalog)
    case skills([Skill])
    case iphone(IPhoneListener)
    // openRouter is openrouter/get's answer: whether oxd has a key stored.
    case openRouter(Bool)
    // sent is session/send's success: the prompt's ID.
    case sent(messageID: String)
    // created is session/create's success: the new session's and prompt's IDs.
    case created(sessionID: String, messageID: String)
    // repository is workspace/get's answer: whether the workspace is in a git
    // repository.
    case repository(Bool)
    // workspace is workspace/create's success: the workspace's ID.
    case workspace(String)
    // image is session/image's answer: the image's bytes and type.
    case image(Data, UTType)
    // folder is session/list_folder's answer: the folder's entries.
    case folder([FolderEntry])
    // file is session/read_file's answer: the file's text.
    case file(String)
    // changes is session/list_changes's answer: the directory's branch and
    // changed files.
    case changes(Changes)
    case done
    case failure(String)
    // unsavedWork is oxd's refusal to remove a worktree holding work the
    // removal would lose, with the reason.
    case unsavedWork(String)
}

struct RPCError: Decodable {
    let code: Int
    let message: String

    // worktreeUnsaved is the code of the unsavedWork refusal.
    static let worktreeUnsaved = -32004
}

// Inbound is one line from oxd, or the end of the connection.
public enum Inbound: Sendable {
    case reply(RequestID, Reply)
    case event(Event)
    case update(String, Update)
    case closed(String)
}

// Event is a workspace or session event.
public enum Event: Sendable, Equatable {
    case workspaceCreated(Workspace)
    case workspaceRemoved(String)
    case sessionCreated(Session)
    case sessionLabeled(String, label: String)
    case sessionDestroyed(String)
    case sessionArchived(String, Bool)
    case sessionPinned(String, Bool)
    // sessionUnread carries the history position of the session's latest
    // unread turn.
    case sessionUnread(String, Int64)
    case sessionRead(String)
    case sessionConfigured(String, Settings)
}

public enum SessionState: String, Sendable, Decodable {
    case running
    case requiresAction = "requires_action"
    case idle
    case background
    case parked
}

// Update is a session update, or a history entry, with what the app shows.
// A tool_use carries its label and summary, and a shell call's command, never
// its whole input.
public enum Update: Sendable, Equatable {
    case prompt(Input)
    case promptQueued(Input)
    case promptCancelled(messageID: String?)
    case textDelta(String)
    case reasoningDelta(String)
    case toolUse(id: String, label: String, summary: String, detail: Tool.Detail = .none)
    // toolResult's images are the IDs of the images the result returned.
    case toolResult(id: String, isError: Bool, text: String = "", images: [String] = [])
    case state(SessionState)
    case approval(Approval)
    // approvalEnded is an approval answered, here or elsewhere, or withdrawn.
    case approvalEnded(String)
    case result(isError: Bool, text: String)
    case exited(String)
    case parked
    // usage is the harness's subscription usage windows, shortest first.
    case usage([UsageWindow])
    case other
}

// UsageWindow is one subscription usage limit: its length, how much of it is
// used, and when it resets.
public struct UsageWindow: Sendable, Equatable, Decodable {
    public let intervalSeconds: Int
    public let usedPercent: Double
    public let resetsAt: Date

    public init(intervalSeconds: Int, usedPercent: Double, resetsAt: Date) {
        self.intervalSeconds = intervalSeconds
        self.usedPercent = usedPercent
        self.resetsAt = resetsAt
    }

    enum CodingKeys: String, CodingKey {
        case intervalSeconds = "interval_seconds"
        case usedPercent = "used_percent"
        case resetsAt = "resets_at"
    }

    // Pace is how the use compares with the share of the window that has
    // passed: under leaves allowance unused at the reset, and over runs out
    // before it.
    public enum Pace: Sendable, Equatable {
        case veryUnder, under, over, veryOver
    }

    // Reading is the window at a moment: its use, pace, and time left, or
    // reset once the reset has passed and the reading is out of date.
    public enum Reading: Sendable, Equatable {
        case current(percent: Int, pace: Pace?, left: String)
        case reset
    }

    // name is the window's length, such as "5h" or "7d".
    public var name: String { compact(intervalSeconds, units: 1) }

    // reading is the window at now. Use within 10 points of the time passed
    // has no pace, and 25 points or more is very under or very over.
    public func reading(at now: Date) -> Reading {
        let left = Int(resetsAt.timeIntervalSince(now).rounded(.up))
        guard left > 0 else { return .reset }
        let passed = 100 * Double(max(intervalSeconds - left, 0)) / Double(intervalSeconds)
        let ahead = usedPercent - passed
        let pace: Pace? =
            switch ahead {
            case ...(-25): .veryUnder
            case ...(-10): .under
            case 25...: .veryOver
            case 10...: .over
            default: nil
            }
        return .current(percent: Int(usedPercent.rounded()), pace: pace, left: compact(max(left, 60), units: 2))
    }
}

// compact is seconds in days, hours, and minutes, at most units of them
// starting from the largest nonzero one, such as "6d 9h" or "44m".
private func compact(_ seconds: Int, units: Int) -> String {
    let parts = [(seconds / 86400, "d"), (seconds % 86400 / 3600, "h"), (seconds % 3600 / 60, "m")]
    guard let first = parts.firstIndex(where: { $0.0 > 0 }) else { return "0m" }
    return parts[first...].prefix(units).filter { $0.0 > 0 }.map { "\($0.0)\($0.1)" }.joined(separator: " ")
}

// Input is a prompt, a message from another session, or session reports.
// images are the IDs of a prompt's images.
public struct Input: Sendable, Equatable, Decodable {
    public struct Report: Sendable, Equatable, Decodable {
        public let fromLabel: String
        public let text: String

        enum CodingKeys: String, CodingKey {
            case fromLabel = "from_label"
            case text
        }
    }

    public let messageID: String?
    public let text: String
    public let fromLabel: String?
    public let reports: [Report]?
    public let images: [String]

    public init(
        messageID: String?, text: String, fromLabel: String? = nil, reports: [Report]? = nil, images: [String] = []
    ) {
        self.messageID = messageID
        self.text = text
        self.fromLabel = fromLabel
        self.reports = reports
        self.images = images
    }

    enum CodingKeys: String, CodingKey {
        case messageID = "message_id"
        case text
        case fromLabel = "from_label"
        case reports
        case images
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messageID = try c.decodeIfPresent(String.self, forKey: .messageID)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        fromLabel = try c.decodeIfPresent(String.self, forKey: .fromLabel)
        reports = try c.decodeIfPresent([Report].self, forKey: .reports)
        images = try c.decodeIfPresent([String].self, forKey: .images) ?? []
    }
}

// FolderEntry is a file or folder in a session's directory.
public struct FolderEntry: Sendable, Equatable, Decodable {
    public let name: String
    public let folder: Bool

    public init(name: String, folder: Bool) {
        self.name = name
        self.folder = folder
    }
}

// Changes is a session's directory's changes from where its branch left the
// workspace's branch: its branch, nil when HEAD is detached, and its changed
// files in no order.
public struct Changes: Sendable, Equatable, Decodable {
    public let branch: String?
    public let files: [ChangedFile]

    public init(branch: String?, files: [ChangedFile]) {
        self.branch = branch
        self.files = files
    }
}

// ChangedFile is a changed file, by slash-separated path relative to the
// session's directory, and the lines its change adds and removes.
public struct ChangedFile: Sendable, Equatable, Decodable {
    public let path: String
    public let status: FileStatus
    public let added: Int
    public let removed: Int

    public init(path: String, status: FileStatus, added: Int, removed: Int) {
        self.path = path
        self.status = status
        self.added = added
        self.removed = removed
    }
}

public enum FileStatus: String, Sendable, Decodable {
    case added
    case modified
    case deleted
}

public struct Workspace: Sendable, Equatable, Identifiable {
    public let id: String
    public let path: String

    public init(id: String, path: String) {
        self.id = id
        self.path = path
    }

    // name is the last component of the workspace's path.
    public var name: String { URL(filePath: path).lastPathComponent }
}

public struct Session: Sendable, Equatable, Identifiable {
    public let id: String
    public let workspaceID: String
    public var label: String
    public let directory: String
    public var state: SessionState
    public let parentID: String?
    public var archived: Bool
    public var pinned: Bool
    // unread is the history position of the latest turn the user has not
    // read, nil when none is.
    public var unread: Int64?
    public let harness: String
    public let createdAt: Date

    public init(
        id: String, workspaceID: String, label: String, directory: String, state: SessionState,
        parentID: String? = nil, archived: Bool = false, pinned: Bool = false, unread: Int64? = nil,
        harness: String, createdAt: Date = .now
    ) {
        self.unread = unread
        self.harness = harness
        self.createdAt = createdAt
        self.id = id
        self.workspaceID = workspaceID
        self.label = label
        self.directory = directory
        self.state = state
        self.parentID = parentID
        self.archived = archived
        self.pinned = pinned
    }
}

// Listing is workspace/list's result: the workspaces, their sessions, and
// each workspace's session IDs, all in oxd's order.
public struct Listing: Sendable, Equatable {
    public var workspaces: [Workspace]
    public var sessions: [String: Session]
    public var order: [String: [String]]

    public init(workspaces: [Workspace], sessions: [Session]) {
        self.workspaces = workspaces
        self.sessions = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0) })
        order = Dictionary(uniqueKeysWithValues: workspaces.map { ($0.id, [String]()) })
        for session in sessions {
            order[session.workspaceID, default: []].append(session.id)
        }
    }
}

// Settings are the model, effort, and permission mode a session uses. The
// effort is empty for a model without effort levels.
public struct Settings: Sendable, Equatable, Decodable {
    public var model: String
    public var effort: String
    public var permissionMode: String

    public init(model: String = "", effort: String = "", permissionMode: String = "") {
        self.model = model
        self.effort = effort
        self.permissionMode = permissionMode
    }

    enum CodingKeys: String, CodingKey {
        case model, effort
        case permissionMode = "permission_mode"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        model = try c.decode(String.self, forKey: .model)
        effort = try c.decodeIfPresent(String.self, forKey: .effort) ?? ""
        permissionMode = try c.decode(String.self, forKey: .permissionMode)
    }
}

// SettingsPatch is the one setting a user changed. session/configure takes
// only that field, and oxd applies it to the session's current settings.
public struct SettingsPatch: Sendable, Equatable {
    // Field is a setting, named as session/configure names it.
    public enum Field: String, Sendable, Equatable {
        case model, effort
        case permissionMode = "permission_mode"
    }

    public let field: Field
    public let value: String

    public init(_ field: Field, _ value: String) {
        self.field = field
        self.value = value
    }

    // applied is settings with the change laid over them.
    func applied(to settings: Settings) -> Settings {
        var settings = settings
        switch field {
        case .model: settings.model = value
        case .effort: settings.effort = value
        case .permissionMode: settings.permissionMode = value
        }
        return settings
    }
}

// Option is a choice harness/list offers: an effort level or a permission
// mode.
public struct Option: Sendable, Equatable, Decodable, Hashable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct Model: Sendable, Equatable, Decodable, Hashable {
    public let id: String
    public let name: String
    public let efforts: [Option]

    public init(id: String, name: String, efforts: [Option]) {
        self.id = id
        self.name = name
        self.efforts = efforts
    }
}

// Catalog is harness/list's result: each harness's models, the permission
// modes every harness takes, and the settings a new session starts with.
public struct Catalog: Sendable, Equatable, Decodable {
    public struct Harness: Sendable, Equatable, Decodable {
        public let models: [Model]

        public init(models: [Model]) {
            self.models = models
        }
    }

    // Defaults are the configured harness, model, effort, and permission mode
    // of a new session. The effort is empty for a model without effort levels.
    public struct Defaults: Sendable, Equatable, Decodable {
        public let harness: String
        public let model: String
        public let effort: String
        public let permissionMode: String

        public init(harness: String, model: String, effort: String, permissionMode: String) {
            self.harness = harness
            self.model = model
            self.effort = effort
            self.permissionMode = permissionMode
        }

        enum CodingKeys: String, CodingKey {
            case harness, model, effort
            case permissionMode = "permission_mode"
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            harness = try c.decode(String.self, forKey: .harness)
            model = try c.decode(String.self, forKey: .model)
            effort = try c.decodeIfPresent(String.self, forKey: .effort) ?? ""
            permissionMode = try c.decode(String.self, forKey: .permissionMode)
        }
    }

    public let harnesses: [String: Harness]
    public let permissionModes: [Option]
    public let defaults: Defaults

    public init(harnesses: [String: Harness], permissionModes: [Option], defaults: Defaults) {
        self.harnesses = harnesses
        self.permissionModes = permissionModes
        self.defaults = defaults
    }

    enum CodingKeys: String, CodingKey {
        case harnesses, defaults
        case permissionModes = "permission_modes"
    }
}

// Skill is one of the user's skills, which a Claude session runs as
// /ox:<name>. The description and argument hint are empty when the skill sets
// none.
public struct Skill: Sendable, Equatable, Decodable {
    public let name: String
    public let description: String
    public let argumentHint: String

    public init(name: String, description: String = "", argumentHint: String = "") {
        self.name = name
        self.description = description
        self.argumentHint = argumentHint
    }

    enum CodingKeys: String, CodingKey {
        case name, description
        case argumentHint = "argument_hint"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        argumentHint = try c.decodeIfPresent(String.self, forKey: .argumentHint) ?? ""
    }
}

// Snapshot is session/get's result, with what the transcript reads.
public struct Snapshot: Sendable, Decodable {
    public let settings: Settings
    public let queued: [Input]
    public let history: [Update]
    public let approvals: [Approval]

    public init(
        settings: Settings = Settings(), queued: [Input], history: [Update], approvals: [Approval] = []
    ) {
        self.settings = settings
        self.queued = queued
        self.history = history
        self.approvals = approvals
    }

    enum CodingKeys: String, CodingKey { case queued, history, approvals }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        settings = try Settings(from: decoder)
        queued = try c.decode([Input].self, forKey: .queued)
        history = try c.decode([Update].self, forKey: .history)
        approvals = try c.decodeIfPresent([Approval].self, forKey: .approvals) ?? []
    }
}

// decodeLine decodes one line from oxd. kinds takes the kind of the request a
// reply answers out of the connection's record. It returns nil for a line the
// app does not read, and throws for a line that is not JSON-RPC.
func decodeLine(_ line: Data, kinds: @escaping @Sendable (RequestID) -> ReplyKind?) throws -> Inbound? {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    decoder.userInfo[kindsKey] = KindLookup(take: kinds)
    return try decoder.decode(Line.self, from: line).inbound
}

private let kindsKey = CodingUserInfoKey(rawValue: "kinds")!

private final class KindLookup: Sendable {
    let take: @Sendable (RequestID) -> ReplyKind?
    init(take: @escaping @Sendable (RequestID) -> ReplyKind?) { self.take = take }
}

private struct Line: Decodable {
    let inbound: Inbound?

    enum CodingKeys: String, CodingKey {
        case id, method, params, result, error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let method = try c.decodeIfPresent(String.self, forKey: .method) {
            inbound = try Self.notification(method, c)
            return
        }
        let id = RequestID(value: try c.decode(Int.self, forKey: .id))
        guard let kind = (decoder.userInfo[kindsKey] as? KindLookup)?.take(id) else {
            inbound = nil
            return
        }
        if let error = try c.decodeIfPresent(RPCError.self, forKey: .error) {
            inbound = .reply(id, error.code == RPCError.worktreeUnsaved ? .unsavedWork(error.message) : .failure(error.message))
            return
        }
        do {
            switch kind {
            case .workspaceList:
                inbound = .reply(id, .listing(try c.decode(ListingResult.self, forKey: .result).listing))
            case .harnessList:
                inbound = .reply(id, .catalog(try c.decode(Catalog.self, forKey: .result)))
            case .skillList:
                inbound = .reply(id, .skills(try c.decode(SkillsResult.self, forKey: .result).skills))
            case .iphoneAddresses:
                inbound = .reply(id, .iphone(try c.decode(IPhoneListener.self, forKey: .result)))
            case .openRouter:
                inbound = .reply(id, .openRouter(try c.decode(OpenRouterResult.self, forKey: .result).keySet))
            case .done:
                inbound = .reply(id, .done)
            case .sessionGet:
                inbound = .reply(id, .transcript(Transcript(snapshot: try c.decode(Snapshot.self, forKey: .result))))
            case .sent:
                inbound = .reply(id, .sent(messageID: try c.decode(SentResult.self, forKey: .result).messageID))
            case .created:
                let result = try c.decode(CreatedResult.self, forKey: .result)
                inbound = .reply(id, .created(sessionID: result.sessionID, messageID: result.messageID))
            case .repository:
                inbound = .reply(id, .repository(try c.decode(RepositoryResult.self, forKey: .result).repository))
            case .workspace:
                inbound = .reply(id, .workspace(try c.decode(WorkspaceID.self, forKey: .result).workspaceID))
            case .image:
                let result = try c.decode(ImageResult.self, forKey: .result)
                inbound = .reply(id, .image(result.data, result.type))
            case .folder:
                inbound = .reply(id, .folder(try c.decode(FolderResult.self, forKey: .result).entries))
            case .file:
                inbound = .reply(id, .file(try c.decode(FileResult.self, forKey: .result).text))
            case .changes:
                inbound = .reply(id, .changes(try c.decode(Changes.self, forKey: .result)))
            }
        } catch {
            inbound = .reply(id, .failure("could not read the reply: \(error)"))
        }
    }

    private static func notification(_ method: String, _ c: KeyedDecodingContainer<CodingKeys>) throws -> Inbound? {
        func params<T: Decodable>(_: T.Type) throws -> T { try c.decode(T.self, forKey: .params) }
        switch method {
        case "session/update":
            let p = try params(UpdateParams.self)
            return .update(p.sessionID, p.update)
        case "workspace/created":
            let p = try params(WorkspaceFields.self)
            return .event(.workspaceCreated(Workspace(id: p.workspaceID, path: p.path)))
        case "workspace/removed":
            return .event(.workspaceRemoved(try params(WorkspaceID.self).workspaceID))
        case "session/created":
            let p = try params(CreatedParams.self)
            return .event(.sessionCreated(p.session.session(in: p.workspaceID)))
        case "session/labeled":
            let p = try params(LabeledParams.self)
            return .event(.sessionLabeled(p.sessionID, label: p.label))
        case "session/destroyed":
            return .event(.sessionDestroyed(try params(SessionID.self).sessionID))
        case "session/configured":
            let p = try params(ConfiguredParams.self)
            return .event(.sessionConfigured(p.sessionID, p.settings))
        case "session/archived", "session/unarchived":
            return .event(.sessionArchived(try params(SessionID.self).sessionID, method == "session/archived"))
        case "session/pinned", "session/unpinned":
            return .event(.sessionPinned(try params(SessionID.self).sessionID, method == "session/pinned"))
        case "session/unread":
            let p = try params(UnreadParams.self)
            return .event(.sessionUnread(p.sessionID, p.unread))
        case "session/read":
            return .event(.sessionRead(try params(SessionID.self).sessionID))
        default:
            return nil
        }
    }
}

private struct SkillsResult: Decodable {
    let skills: [Skill]
}

private struct SentResult: Decodable {
    let messageID: String
    enum CodingKeys: String, CodingKey {
        case messageID = "message_id"
    }
}

private struct CreatedResult: Decodable {
    let sessionID: String
    let messageID: String
    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case messageID = "message_id"
    }
}

private struct RepositoryResult: Decodable {
    let repository: Bool
}

private struct OpenRouterResult: Decodable {
    let keySet: Bool

    enum CodingKeys: String, CodingKey {
        case keySet = "key_set"
    }
}

// ImageResult is session/image's result; JSONDecoder reads its base64 data.
// Its mime_type must name an image type the system declares.
private struct ImageResult: Decodable {
    let data: Data
    let type: UTType

    enum CodingKeys: String, CodingKey { case data, mimeType = "mime_type" }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        data = try c.decode(Data.self, forKey: .data)
        let mimeType = try c.decode(String.self, forKey: .mimeType)
        guard let type = UTType(mimeType: mimeType), type.isDeclared, type.conforms(to: .image) else {
            throw DecodingError.dataCorruptedError(forKey: .mimeType, in: c, debugDescription: "not an image type: \(mimeType)")
        }
        self.type = type
    }
}

private struct FolderResult: Decodable {
    let entries: [FolderEntry]
}

private struct FileResult: Decodable {
    let text: String
}

private struct SessionID: Decodable {
    let sessionID: String
    enum CodingKeys: String, CodingKey { case sessionID = "session_id" }
}

private struct ConfiguredParams: Decodable {
    let sessionID: String
    let settings: Settings

    enum CodingKeys: String, CodingKey { case sessionID = "session_id" }

    init(from decoder: Decoder) throws {
        sessionID = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .sessionID)
        settings = try Settings(from: decoder)
    }
}

private struct WorkspaceID: Decodable {
    let workspaceID: String
    enum CodingKeys: String, CodingKey { case workspaceID = "workspace_id" }
}

private struct LabeledParams: Decodable {
    let sessionID: String
    let label: String
    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case label
    }
}

private struct WorkspaceFields: Decodable {
    let workspaceID: String
    let path: String
    enum CodingKeys: String, CodingKey {
        case workspaceID = "workspace_id"
        case path
    }
}

// SessionFields is a session as workspace/list and session/created give it.
private struct SessionFields: Decodable {
    struct Child: Decodable {
        let parentID: String
        enum CodingKeys: String, CodingKey { case parentID = "parent_id" }
    }

    let sessionID: String
    let label: String
    let directory: String
    let state: SessionState
    let child: Child?
    let archived: Bool?
    let pinned: Bool?
    let unread: Int64?
    let harness: String
    let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case createdAt = "created_at"
        case label, directory, state, child, archived, pinned, unread, harness
    }

    func session(in workspaceID: String) -> Session {
        Session(
            id: sessionID, workspaceID: workspaceID, label: label, directory: directory, state: state,
            parentID: child?.parentID, archived: archived ?? false, pinned: pinned ?? false, unread: unread,
            harness: harness, createdAt: createdAt
        )
    }
}

private struct UnreadParams: Decodable {
    let sessionID: String
    let unread: Int64
    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case unread
    }
}

private struct CreatedParams: Decodable {
    let workspaceID: String
    let session: SessionFields

    enum CodingKeys: String, CodingKey { case workspaceID = "workspace_id" }

    init(from decoder: Decoder) throws {
        workspaceID = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .workspaceID)
        session = try SessionFields(from: decoder)
    }
}

private struct ListingResult: Decodable {
    struct Entry: Decodable {
        let workspaceID: String
        let path: String
        let sessions: [SessionFields]
        enum CodingKeys: String, CodingKey {
            case workspaceID = "workspace_id"
            case path, sessions
        }
    }

    let workspaces: [Entry]

    var listing: Listing {
        Listing(
            workspaces: workspaces.map { Workspace(id: $0.workspaceID, path: $0.path) },
            sessions: workspaces.flatMap { entry in entry.sessions.map { $0.session(in: entry.workspaceID) } }
        )
    }
}

private struct UpdateParams: Decodable {
    let sessionID: String
    let update: Update

    enum CodingKeys: String, CodingKey { case sessionID = "session_id" }

    init(from decoder: Decoder) throws {
        sessionID = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .sessionID)
        update = try Update(from: decoder)
    }
}

extension Update: Decodable {
    private enum CodingKeys: String, CodingKey {
        case type, text, error, state, input, result, images, usage
        case requestID = "request_id"
        case messageID = "message_id"
        case toolUseID = "tool_use_id"
        case toolName = "tool_name"
    }

    private struct Outcome: Decodable {
        let text: String
        let isError: Bool
        enum CodingKeys: String, CodingKey {
            case text
            case isError = "is_error"
        }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "prompt":
            self = .prompt(try Input(from: decoder))
        case "prompt_queued":
            self = .promptQueued(try Input(from: decoder))
        case "prompt_cancelled":
            self = .promptCancelled(messageID: try c.decodeIfPresent(String.self, forKey: .messageID))
        case "text_delta":
            self = .textDelta(try c.decode(String.self, forKey: .text))
        case "reasoning_delta":
            self = .reasoningDelta(try c.decode(String.self, forKey: .text))
        case "tool_use":
            let name = try c.decode(String.self, forKey: .toolName)
            let input = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: .input)
            func string(_ key: String) -> String? { try? input?.decode(String.self, forKey: AnyKey(stringValue: key)) }
            self = .toolUse(
                id: try c.decode(String.self, forKey: .toolUseID),
                label: toolLabel(name),
                summary: toolSummary(name, keys: input?.allKeys.map(\.stringValue) ?? [], string),
                detail: toolDetail(name, string)
            )
        case "tool_result":
            let outcome = try c.decode(Outcome.self, forKey: .result)
            self = .toolResult(
                id: try c.decode(String.self, forKey: .toolUseID), isError: outcome.isError, text: outcome.text,
                images: try c.decodeIfPresent([String].self, forKey: .images) ?? [])
        case "state":
            self = .state(try c.decode(SessionState.self, forKey: .state))
        case "result":
            let outcome = try c.decode(Outcome.self, forKey: .result)
            self = .result(isError: outcome.isError, text: outcome.text)
        case "exited":
            self = .exited(try c.decode(String.self, forKey: .error))
        case "parked":
            self = .parked
        case "usage":
            self = .usage(try c.decode([UsageWindow].self, forKey: .usage))
        case "approval":
            self = .approval(try Approval(from: decoder))
        case "approval_answered", "approval_cancelled":
            self = .approvalEnded(try c.decode(String.self, forKey: .requestID))
        default:
            self = .other
        }
    }
}

struct AnyKey: CodingKey {
    let stringValue: String
    var intValue: Int? { nil }
    init(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

// Ox's own MCP tools, which Claude Code and Pi name with the mcp__ox__ prefix
// and Ur names as Ox does.
private let oxPrefix = "mcp__ox__"
let oxTools: Set = [
    "list_models", "list_sessions", "send_message", "read_session", "archive_session", "unarchive_session",
    "create_session", "create_top_level_session",
]

// Ur's and Pi's tools, shown by the name of Claude Code's matching tool.
private let harnessLabels = [
    "shell": "Bash", "view_image": "View",
    "bash": "Bash", "read": "Read", "edit": "Edit", "write": "Write", "grep": "Grep", "find": "Glob", "ls": "LS",
]

// The input field that summarizes a tool call ahead of the known fields, by
// the tool's name, Ox's tools without their prefix.
let subjectField = [
    "Bash": "description",
    "send_message": "text", "create_session": "title", "create_top_level_session": "title",
]

// The fields that summarize other tools, in the order tools list them.
private let subjectFields = [
    "command", "file_path", "path", "pattern", "url", "query", "prompt", "description", "skill", "name",
]

func oxTool(_ tool: String) -> String? {
    let name = tool.hasPrefix(oxPrefix) ? String(tool.dropFirst(oxPrefix.count)) : tool
    return oxTools.contains(name) ? name : nil
}

// toolLabel is the name a tool call shows: Ur's and Pi's tools by their
// Claude Code names, Ox's tools in PascalCase, and every other tool as it
// arrives.
func toolLabel(_ tool: String) -> String {
    if let label = harnessLabels[tool] { return label }
    guard let name = oxTool(tool) else { return tool }
    return name.split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined()
}

// toolSummary is the first nonblank line of what a tool call acts on, cut to
// 120 characters: from the tool's subject field, a known field, or else the
// string fields by name, the first that has one. keys are the input's fields,
// and string reads one as a string.
func toolSummary(_ tool: String, keys: [String], _ string: (String) -> String?) -> String {
    let fields = (subjectField[oxTool(tool) ?? tool].map { [$0] } ?? []) + subjectFields + keys.sorted()
    for field in fields {
        if let line = string(field).map(firstLine), !line.isEmpty { return line }
    }
    return ""
}

// toolCommand is a shell call's command, or nil for any other tool.
func toolCommand(_ tool: String, _ string: (String) -> String?) -> String? {
    toolLabel(tool) == "Bash" ? string("command") : nil
}

// toolDetail is what a call's row keeps from its input: a shell call's
// command, which the row shows expanded, or a send_message call's recipient
// and text, which the row shows as a message.
func toolDetail(_ tool: String, _ string: (String) -> String?) -> Tool.Detail {
    if let command = toolCommand(tool, string) { return .shell(Tool.Shell(command: command)) }
    if oxTool(tool) == "send_message", let to = string("to"), let text = string("text") {
        return .message(Tool.Message(to: to, text: text))
    }
    return .none
}
