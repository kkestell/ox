import Foundation
import UniformTypeIdentifiers

// The types of oxd's protocol the app reads, decoded with the protocol's
// snake_case names. See docs/dev/protocol.md.

public struct RequestID: Hashable, Sendable {
    public let value: Int
}

// Request is a request the app sends. Its definition gives its method, its
// params, and how its reply is read.
public enum Request: Sendable {
    case workspaceList
    case harnessList
    case skillList
    case iphonePairing
    case iphoneUnpair
    case openRouterGet
    case openRouterSet(String)
    case openRouterClear
    case sessionGet(String)
    case sessionSend(String, Submit, text: String, images: [Data])
    case sessionConfigure(String, SettingsPatch)
    case sessionInterrupt(String)
    case sessionStopProcess(String, process: String)
    case sessionResume(String)
    case sessionEditFollowUp(String, messageID: String, FollowUpPatch)
    case sessionRemoveFollowUp(String, messageID: String)
    case sessionApprove(String, requestID: String, ApprovalResponse)
    case workspaceCreate(path: String)
    case workspaceRemove(String)
    // workspaceRename's empty name clears the workspace's name.
    case workspaceRename(String, name: String)
    case workspaceGet(String)
    case sessionCreate(Creation)
    // sessionArchive's discardChanges removes a worktree's folder without
    // session/destroy's checks; it is sent only when true.
    case sessionArchive(String, discardChanges: Bool)
    case sessionUnarchive(String)
    case sessionPin(String)
    case sessionUnpin(String)
    case sessionRename(String, title: String)
    // sessionMarkRead marks the session read through the history position
    // of its latest unread turn that the user has seen.
    case sessionMarkRead(String, through: Int64)
    case sessionDestroy(String)
    case sessionImage(String, imageID: String)
    // sessionListFolder takes a path relative to the session's directory,
    // empty for the directory itself. sessionReadFile also takes an absolute
    // path in another checkout of the session's workspace.
    case sessionListFolder(String, path: String)
    case sessionReadFile(String, path: String)
    case sessionListChanges(String)

    // Definition is a request as the wire carries it: its method, its params,
    // and the decoder of its reply's result.
    struct Definition: Sendable {
        let method: String
        let params: [String: JSONValue]
        let reply: ReplyDecoder

        func line(id: RequestID) -> Data {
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

    var definition: Definition {
        let done: ReplyDecoder = { _ in .done }
        switch self {
        case .workspaceList:
            return Definition(method: "workspace/list", params: [:]) { .listing(try ListingResult(from: $0).listing) }
        case .harnessList:
            return Definition(method: "harness/list", params: [:]) { .catalog(try Catalog(from: $0)) }
        case .skillList:
            return Definition(method: "skill/list", params: [:]) { .skills(try field($0, "skills")) }
        case .iphonePairing:
            return Definition(method: "remote/pairing", params: [:]) { .iphone(try IPhonePairing(from: $0)) }
        case .iphoneUnpair:
            return Definition(method: "remote/unpair", params: [:]) { .iphone(try IPhonePairing(from: $0)) }
        case .openRouterGet:
            return Definition(method: "openrouter/get", params: [:]) { .openRouter(try field($0, "key_set")) }
        case .openRouterSet(let key):
            return Definition(method: "openrouter/set", params: ["key": .string(key)], reply: done)
        case .openRouterClear:
            return Definition(method: "openrouter/clear", params: [:], reply: done)
        case .sessionGet(let sessionID):
            return Definition(method: "session/get", params: ["session_id": .string(sessionID)]) {
                .transcript(Transcript(snapshot: try Snapshot(from: $0)))
            }
        case .sessionSend(let sessionID, let submit, let text, let images):
            var params = promptParams(text: text, images: images)
            params["session_id"] = .string(sessionID)
            return Definition(method: submit.rawValue, params: params, reply: done)
        case .sessionResume(let sessionID):
            return Definition(method: "session/resume", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionEditFollowUp(let sessionID, let messageID, let patch):
            var params = patch.params
            params["session_id"] = .string(sessionID)
            params["message_id"] = .string(messageID)
            return Definition(method: "session/edit_follow_up", params: params, reply: done)
        case .sessionRemoveFollowUp(let sessionID, let messageID):
            return Definition(
                method: "session/remove_follow_up",
                params: ["session_id": .string(sessionID), "message_id": .string(messageID)], reply: done)
        case .sessionConfigure(let sessionID, let patch):
            return Definition(
                method: "session/configure", params: ["session_id": .string(sessionID), patch.field.rawValue: .string(patch.value)],
                reply: done)
        case .sessionInterrupt(let sessionID):
            return Definition(method: "session/interrupt", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionStopProcess(let sessionID, let process):
            return Definition(
                method: "session/stop_process", params: ["session_id": .string(sessionID), "process_id": .string(process)],
                reply: done)
        case .sessionApprove(let sessionID, let requestID, let response):
            return Definition(
                method: "session/approve",
                params: ["session_id": .string(sessionID), "request_id": .string(requestID), "response": response.value],
                reply: done)
        case .workspaceCreate(let path):
            return Definition(method: "workspace/create", params: ["path": .string(path)]) {
                .workspace(try field($0, "workspace_id"))
            }
        case .workspaceRemove(let workspaceID):
            return Definition(method: "workspace/remove", params: ["workspace_id": .string(workspaceID)], reply: done)
        case .workspaceRename(let workspaceID, let name):
            return Definition(
                method: "workspace/rename", params: ["workspace_id": .string(workspaceID), "name": .string(name)],
                reply: done)
        case .workspaceGet(let workspaceID):
            return Definition(method: "workspace/get", params: ["workspace_id": .string(workspaceID)]) {
                .repository(try field($0, "repository"))
            }
        case .sessionCreate(let creation):
            return Definition(method: "session/create", params: creation.params) {
                .created(sessionID: try field($0, "session_id"))
            }
        case .sessionArchive(let sessionID, let discardChanges):
            var params: [String: JSONValue] = ["session_id": .string(sessionID)]
            if discardChanges { params["discard_changes"] = .bool(true) }
            return Definition(method: "session/archive", params: params) {
                .archived(worktreeWarning: try $0.container(keyedBy: AnyKey.self)
                    .decodeIfPresent(String.self, forKey: AnyKey(stringValue: "worktree_warning")))
            }
        case .sessionUnarchive(let sessionID):
            return Definition(method: "session/unarchive", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionPin(let sessionID):
            return Definition(method: "session/pin", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionUnpin(let sessionID):
            return Definition(method: "session/unpin", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionRename(let sessionID, let title):
            return Definition(
                method: "session/rename", params: ["session_id": .string(sessionID), "title": .string(title)], reply: done)
        case .sessionMarkRead(let sessionID, let through):
            return Definition(
                method: "session/mark_read", params: ["session_id": .string(sessionID), "through": .number(Decimal(through))],
                reply: done)
        case .sessionDestroy(let sessionID):
            return Definition(method: "session/destroy", params: ["session_id": .string(sessionID)], reply: done)
        case .sessionImage(let sessionID, let imageID):
            return Definition(method: "session/image", params: ["session_id": .string(sessionID), "image_id": .string(imageID)]) {
                let result = try ImageResult(from: $0)
                return .image(result.data, result.type)
            }
        case .sessionListFolder(let sessionID, let path):
            return Definition(method: "session/list_folder", params: ["session_id": .string(sessionID), "path": .string(path)]) {
                .folder(try field($0, "entries"))
            }
        case .sessionReadFile(let sessionID, let path):
            return Definition(method: "session/read_file", params: ["session_id": .string(sessionID), "path": .string(path)]) {
                .file(try FileContent(from: $0))
            }
        case .sessionListChanges(let sessionID):
            return Definition(method: "session/list_changes", params: ["session_id": .string(sessionID)]) {
                .changes(try Changes(from: $0))
            }
        }
    }
}

// ReplyDecoder reads a request's reply from a decoder at the reply's result.
typealias ReplyDecoder = @Sendable (any Decoder) throws -> Reply

// field decodes the result's field named key.
func field<T: Decodable>(_ decoder: any Decoder, _ key: String) throws -> T {
    try decoder.container(keyedBy: AnyKey.self).decode(T.self, forKey: AnyKey(stringValue: key))
}

// promptParams are a prompt's fields as session/send and session/create take
// them. Images are sent as base64, and only when there are any.
func promptParams(text: String, images: [Data]) -> [String: JSONValue] {
    var params: [String: JSONValue] = ["text": .string(text)]
    if !images.isEmpty { params["images"] = .array(images.map { .string($0.base64EncodedString()) }) }
    return params
}

// Submit is how a prompt goes to a session: sent, which steers a working
// turn; queued as a follow-up for after the turn; or sent in place of the
// turn, which stops it. Each is its own method.
public enum Submit: String, Sendable, Equatable {
    case send = "session/send"
    case queue = "session/queue_follow_up"
    case stopAndSend = "session/stop_and_send"
}

// FollowUp is a prompt oxd holds for after the session's turn, in the queue
// session/follow_ups sends whole. images are its stored images' IDs.
public struct FollowUp: Sendable, Equatable, Identifiable, Decodable {
    public let messageID: String
    public let text: String
    public let images: [String]

    public var id: String { messageID }

    public init(messageID: String, text: String, images: [String] = []) {
        self.messageID = messageID
        self.text = text
        self.images = images
    }

    enum CodingKeys: String, CodingKey {
        case messageID = "message_id"
        case text, images
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messageID = try c.decode(String.self, forKey: .messageID)
        text = try c.decode(String.self, forKey: .text)
        images = try c.decodeIfPresent([String].self, forKey: .images) ?? []
    }
}

// FollowUpPatch is what the user changed in a follow-up: its text, if
// changed, the stored images removed, and the images added. session/
// edit_follow_up takes only the fields that hold a change.
public struct FollowUpPatch: Sendable, Equatable {
    public let text: String?
    public let removeImageIDs: [String]
    public let images: [Data]

    var params: [String: JSONValue] {
        var params: [String: JSONValue] = [:]
        if let text { params["text"] = .string(text) }
        if !removeImageIDs.isEmpty { params["remove_image_ids"] = .array(removeImageIDs.map(JSONValue.string)) }
        if !images.isEmpty { params["images"] = .array(images.map { .string($0.base64EncodedString()) }) }
        return params
    }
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
// the tool with, or deny with the message the model reads.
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

// Reply is a request's result, decoded by the connection's reader.
public enum Reply: Sendable {
    case listing(Listing)
    case transcript(Transcript)
    case catalog(Catalog)
    case skills([Skill])
    case iphone(IPhonePairing)
    // openRouter is openrouter/get's answer: whether oxd has a key stored.
    case openRouter(Bool)
    // created is session/create's success: the new session's ID.
    case created(sessionID: String)
    // repository is workspace/get's answer: whether the workspace is in a git
    // repository.
    case repository(Bool)
    // workspace is workspace/create's success: the workspace's ID.
    case workspace(String)
    // archived is session/archive's success, with why oxd left a worktree's
    // folder behind, if it did.
    case archived(worktreeWarning: String?)
    // image is session/image's answer: the image's bytes and type.
    case image(Data, UTType)
    // folder is session/list_folder's answer: the folder's entries.
    case folder([FolderEntry])
    // file is session/read_file's answer: the file's contents.
    case file(FileContent)
    // changes is session/list_changes's answer: the directory's branch and
    // changed files.
    case changes(Changes)
    case done
    case failure(String)
    // unsavedWork is oxd's refusal to remove a worktree holding work the
    // removal would lose, with the reason.
    case unsavedWork(String)
}

public enum FileContent: Sendable, Equatable, Decodable {
    case text(String)
    case image(Data, UTType)

    private enum CodingKeys: String, CodingKey { case text, image }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch (c.contains(.text), c.contains(.image)) {
        case (true, false):
            self = .text(try c.decode(String.self, forKey: .text))
        case (false, true):
            let result = try c.decode(ImageResult.self, forKey: .image)
            self = .image(result.data, result.type)
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: c.codingPath, debugDescription: "expected either text or image"))
        }
    }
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
    // workspaceRenamed carries the workspace's new name, nil when cleared.
    case workspaceRenamed(String, name: String?)
    case sessionCreated(Session)
    case sessionLabeled(String, label: String)
    case sessionDestroyed(String)
    case sessionArchived(String, Bool)
    case sessionPinned(String, Bool)
    // sessionUnread carries the history position of the session's latest
    // unread turn.
    case sessionUnread(String, Int64)
    case sessionRead(String)
    // sessionConfigured carries the settings the session uses, the model and
    // effort change waiting to apply, if any, and the failure of a change.
    case sessionConfigured(String, Settings, pending: ModelEffort?, error: String?)
    // sessionPaused is a Stop pausing the session, or a resume or send
    // unpausing it.
    case sessionPaused(String, Bool)
    // sessionFollowUps is the session's whole follow-up queue, and why a
    // handoff failed and discarded the rest, if one did.
    case sessionFollowUps(String, [FollowUp], error: String?)
}

public enum SessionState: String, Sendable, Decodable {
    case running
    case requiresAction = "requires_action"
    case idle
    case background
    case parked

    // isWorking is whether the session runs a turn or waits on an approval.
    public var isWorking: Bool {
        switch self {
        case .running, .requiresAction: true
        case .idle, .background, .parked: false
        }
    }

    public var isQuiet: Bool { !isWorking }
}

// Update is a session update, or a history entry, with what the app shows.
public enum Update: Sendable, Equatable {
    // prompt's sidebarRecency is the session's new place in the sidebar's
    // order, sent only live and only for a direct user prompt. turnStartedAt
    // is when the turn the session works on began, sent only live while it
    // works.
    case prompt(Input, sidebarRecency: Int64?, turnStartedAt: Date?)
    case promptQueued(Input)
    // promptCancelled is a queued input dropped: by a Stop, with no error, or
    // by a failed handoff or the harness's exit, with the error.
    case promptCancelled(messageID: String?, error: String?)
    case textDelta(String)
    case reasoningDelta(String)
    // toolUse's input is the call's compactInput, and command a shell call's
    // whole command.
    case toolUse(id: String, tool: String, input: [String: String] = [:], command: String? = nil)
    // toolResult's images are the IDs of the images the result returned.
    case toolResult(id: String, isError: Bool, text: String = "", images: [String] = [])
    // state's turnStartedAt is when the turn began, sent only live while the
    // session works.
    case state(SessionState, turnStartedAt: Date?)
    case approval(Approval)
    // approvalEnded is an approval answered, here or elsewhere, or withdrawn.
    case approvalEnded(String)
    case result(isError: Bool, text: String)
    case exited(String)
    case parked
    // usage is the harness's subscription usage windows, shortest first.
    case usage([UsageWindow])
    // context is the context in use against the model's window, or nil once
    // the harness no longer knows it.
    case context(ContextUsage?)
    // processes is the session's whole process inventory, in oxd's order.
    // It never enters history.
    case processes([ShellProcess])
    case other
}

// ContextUsage is the tokens in the model's context and the model's context
// window, which is positive.
public struct ContextUsage: Sendable, Equatable, Decodable {
    public let tokens: Int
    public let window: Int

    public init(tokens: Int, window: Int) {
        self.tokens = tokens
        self.window = window
    }

    enum CodingKeys: String, CodingKey { case tokens, window }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tokens = try c.decode(Int.self, forKey: .tokens)
        window = try c.decode(Int.self, forKey: .window)
        guard window > 0 else {
            throw DecodingError.dataCorruptedError(forKey: .window, in: c, debugDescription: "context window \(window) is not positive")
        }
    }

    // fraction is the share of the window in use, from 0 to 1.
    public var fraction: Double { min(max(Double(tokens) / Double(window), 0), 1) }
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

    // reading is the window at now. Use within 10 points of the share of time
    // passed has no pace, and use 25 points or more off it is very under or
    // very over.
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

public struct ShellTermination: Sendable, Equatable, Decodable {
    public enum Kind: Sendable, Equatable {
        case exit(Int)
        case signal(Int)
    }

    public let kind: Kind
    public let stopped: Bool

    enum CodingKeys: String, CodingKey {
        case exitCode = "exit_code"
        case signal, stopped
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch (try c.decodeIfPresent(Int.self, forKey: .exitCode), try c.decodeIfPresent(Int.self, forKey: .signal)) {
        case (let code?, nil): kind = .exit(code)
        case (nil, let signal?): kind = .signal(signal)
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: c.codingPath, debugDescription: "expected an exit code or a signal"))
        }
        stopped = try c.decodeIfPresent(Bool.self, forKey: .stopped) ?? false
    }
}

public struct ShellCompletion: Sendable, Equatable, Decodable {
    public let processID: String
    public let command: String
    public let output: String
    public let termination: ShellTermination

    enum CodingKeys: String, CodingKey {
        case processID = "process_id"
        case command, output
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        processID = try c.decode(String.self, forKey: .processID)
        command = try c.decode(String.self, forKey: .command)
        output = try c.decode(String.self, forKey: .output)
        termination = try ShellTermination(from: decoder)
    }
}

// ShellProcess is a shell process: a row of the session's processes, or the
// row an Ox shell tool returns. Only a tool's run and wait results carry
// output; it is empty otherwise.
public struct ShellProcess: Sendable, Equatable, Identifiable, Decodable {
    public enum State: Sendable, Equatable {
        case waiting, background, stopping
        case ended(ShellTermination, finishedAt: Date)
    }

    public let processID: String
    public let command: String
    public let description: String?
    public let startedAt: Date
    public let output: String
    public let state: State

    public var id: String { processID }

    enum CodingKeys: String, CodingKey {
        case processID = "process_id"
        case startedAt = "started_at"
        case finishedAt = "finished_at"
        case command, description, output, state
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        processID = try c.decode(String.self, forKey: .processID)
        command = try c.decode(String.self, forKey: .command)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        startedAt = try c.decode(Date.self, forKey: .startedAt)
        output = try c.decodeIfPresent(String.self, forKey: .output) ?? ""
        switch try c.decode(String.self, forKey: .state) {
        case "waiting": state = .waiting
        case "background": state = .background
        case "stopping": state = .stopping
        case "exited", "signaled":
            state = .ended(try ShellTermination(from: decoder), finishedAt: try c.decode(Date.self, forKey: .finishedAt))
        default: throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "unknown shell state")
        }
    }
}

// Sender is the session a message or report came from: its ID, its label as
// of sending, and its name among its parent's children, nil for a top-level
// session.
public struct Sender: Sendable, Equatable, Decodable {
    public let id: String
    public let label: String
    public let name: String?

    public init(id: String, label: String, name: String? = nil) {
        self.id = id
        self.label = label
        self.name = name
    }

    enum CodingKeys: String, CodingKey {
        case id = "from"
        case label = "from_label"
        case name = "from_name"
    }
}

// Input is a prompt, a message from another session, session reports, or a
// background command completion. images are the IDs of a prompt's images.
public struct Input: Sendable, Equatable, Decodable {
    public struct Report: Sendable, Equatable, Decodable {
        public let sender: Sender
        public let text: String

        enum CodingKeys: String, CodingKey { case text }

        public init(from decoder: Decoder) throws {
            sender = try Sender(from: decoder)
            text = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .text)
        }
    }

    public let messageID: String?
    public let text: String
    // sender is a message's sender, nil for any other input.
    public let sender: Sender?
    public let reports: [Report]?
    public let images: [String]
    public let shellCompletion: ShellCompletion?

    public init(messageID: String?, text: String, images: [String] = []) {
        self.messageID = messageID
        self.text = text
        self.sender = nil
        self.reports = nil
        self.images = images
        self.shellCompletion = nil
    }

    enum CodingKeys: String, CodingKey {
        case messageID = "message_id"
        case text
        case from
        case reports
        case images
        case shellCompletion = "shell_completion"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messageID = try c.decodeIfPresent(String.self, forKey: .messageID)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        sender = c.contains(.from) ? try Sender(from: decoder) : nil
        reports = try c.decodeIfPresent([Report].self, forKey: .reports)
        images = try c.decodeIfPresent([String].self, forKey: .images) ?? []
        shellCompletion = try c.decodeIfPresent(ShellCompletion.self, forKey: .shellCompletion)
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
    // name is the name the user gave the workspace, nil when it has none.
    public var name: String?

    public init(id: String, path: String, name: String? = nil) {
        self.id = id
        self.path = path
        self.name = name
    }

    // displayName is the workspace's name, or else its folder's.
    public var displayName: String { name ?? folderName }

    // folderName is the last component of the workspace's path.
    public var folderName: String { URL(filePath: path).lastPathComponent }
}

public struct Session: Sendable, Equatable, Identifiable {
    // Child is what makes a session a child: its parent, and its name among
    // the parent's children.
    public struct Child: Sendable, Equatable, Decodable {
        public let parentID: String
        public let name: String

        public init(parentID: String, name: String) {
            self.parentID = parentID
            self.name = name
        }

        enum CodingKeys: String, CodingKey {
            case parentID = "parent_id"
            case name
        }
    }

    public let id: String
    public let workspaceID: String
    public var label: String
    public let directory: String
    // worktree is the worktree the session works in, nil when it works in
    // the workspace's directory.
    public let worktree: String?
    public private(set) var state: SessionState
    // turnStartedAt is when the turn began, set only while the session works.
    public private(set) var turnStartedAt: Date?
    public let child: Child?
    public var archived: Bool
    public var pinned: Bool
    // paused is whether a Stop paused the session, until a resume or a send.
    public var paused: Bool
    // unread is the history position of the latest turn the user has not
    // read, nil when none is.
    public var unread: Int64?
    // sidebarRecency orders top-level sessions in the sidebar, most recent
    // first: oxd's record of the last direct user prompt, in microseconds.
    // A child has none before its first direct prompt.
    public var sidebarRecency: Int64?
    // processStarts are the start times of the session's unfinished shell
    // processes, stopping ones included.
    public var processStarts: [Date]
    // pending is the model and effort change oxd holds until the harness
    // applies it between turns.
    public var pending: ModelEffort?
    public let harness: String
    public let createdAt: Date

    public init(
        id: String, workspaceID: String, label: String, directory: String, worktree: String? = nil,
        state: SessionState, turnStartedAt: Date? = nil, child: Child? = nil, archived: Bool = false,
        pinned: Bool = false, paused: Bool = false, unread: Int64? = nil, sidebarRecency: Int64? = nil,
        processStarts: [Date] = [], pending: ModelEffort? = nil, harness: String, createdAt: Date = .now
    ) {
        self.paused = paused
        self.unread = unread
        self.sidebarRecency = sidebarRecency
        self.processStarts = processStarts
        self.pending = pending
        self.harness = harness
        self.createdAt = createdAt
        self.id = id
        self.workspaceID = workspaceID
        self.label = label
        self.directory = directory
        self.worktree = worktree
        self.state = state
        self.child = child
        self.archived = archived
        self.pinned = pinned
        show(state, turnStartedAt: turnStartedAt)
    }

    // show sets the session's state, and when the turn began while it works,
    // as oxd's showLocked does.
    mutating func show(_ state: SessionState, turnStartedAt: Date?) {
        self.state = state
        self.turnStartedAt = state.isWorking ? turnStartedAt : nil
    }

    // tookPrompt records when the turn began from a prompt the session took
    // while it works.
    mutating func tookPrompt(turnStartedAt: Date) {
        if state.isWorking { self.turnStartedAt = turnStartedAt }
    }

    // waitsOnUser is whether the session asks the user a question or for an
    // approval.
    public var waitsOnUser: Bool { !archived && state == .requiresAction }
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

// ModelEffort is a model and effort change oxd has accepted and the harness
// has not applied yet.
public struct ModelEffort: Sendable, Equatable, Decodable {
    public let model: String
    public let effort: String

    public init(model: String, effort: String) {
        self.model = model
        self.effort = effort
    }

    enum CodingKeys: String, CodingKey { case model, effort }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        model = try c.decode(String.self, forKey: .model)
        effort = try c.decodeIfPresent(String.self, forKey: .effort) ?? ""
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
        // skills is whether the harness's sessions run the user's skills.
        public let skills: Bool

        public init(models: [Model], skills: Bool) {
            self.models = models
            self.skills = skills
        }
    }

    // Defaults are the configured harness and settings of a new session.
    public struct Defaults: Sendable, Equatable, Decodable {
        public let harness: String
        public let settings: Settings

        public init(harness: String, settings: Settings) {
            self.harness = harness
            self.settings = settings
        }

        enum CodingKeys: String, CodingKey { case harness }

        public init(from decoder: Decoder) throws {
            harness = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .harness)
            settings = try Settings(from: decoder)
        }
    }

    public let harnesses: [String: Harness]
    public let permissionModes: [Option]
    public let defaults: Defaults
    public let oxTools: OxTools
    // commands are oxd's built-in slash commands, which every harness runs.
    public let commands: [Skill]

    public init(
        harnesses: [String: Harness], permissionModes: [Option], defaults: Defaults, oxTools: OxTools = .none,
        commands: [Skill] = []
    ) {
        self.harnesses = harnesses
        self.permissionModes = permissionModes
        self.defaults = defaults
        self.oxTools = oxTools
        self.commands = commands
    }

    enum CodingKeys: String, CodingKey {
        case harnesses, defaults, commands
        case permissionModes = "permission_modes"
        case oxTools = "ox_tools"
    }
}

// OxTools are Ox's own MCP tools, which Claude Code and Pi name with the
// prefix of the MCP server's name and Ur names as Ox does.
public struct OxTools: Sendable, Equatable, Decodable {
    public let server: String
    public let names: Set<String>

    // none names no tool, for the time before the catalog arrives.
    public static let none = OxTools(server: "", names: [])

    public init(server: String, names: Set<String>) {
        self.server = server
        self.names = names
    }

    // name is an Ox tool's name without its prefix, or nil for any other
    // tool.
    public func name(of tool: String) -> String? {
        let prefix = "mcp__\(server)__"
        let name = tool.hasPrefix(prefix) ? String(tool.dropFirst(prefix.count)) : tool
        return names.contains(name) ? name : nil
    }
}

// Skill is a slash command a prompt runs as /<name>: one of the user's skills
// or one of oxd's built-in commands. The description and argument hint are
// empty when it sets none.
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

// Snapshot is session/get's result, with what the transcript reads. Its
// pending change is left to the listing, which session/configured keeps
// current for every session.
public struct Snapshot: Sendable, Decodable {
    public let settings: Settings
    public let queued: [Input]
    public let history: [Update]
    public let approvals: [Approval]
    public let followUps: [FollowUp]
    public let processes: [ShellProcess]

    public init(
        settings: Settings = Settings(), queued: [Input], history: [Update], approvals: [Approval] = [],
        followUps: [FollowUp] = [], processes: [ShellProcess] = []
    ) {
        self.settings = settings
        self.queued = queued
        self.history = history
        self.approvals = approvals
        self.followUps = followUps
        self.processes = processes
    }

    enum CodingKeys: String, CodingKey {
        case queued, history, approvals, processes
        case followUps = "follow_ups"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        settings = try Settings(from: decoder)
        processes = try c.decode([ShellProcess].self, forKey: .processes)
        queued = try c.decode([Input].self, forKey: .queued)
        history = try c.decode([Update].self, forKey: .history)
        approvals = try c.decodeIfPresent([Approval].self, forKey: .approvals) ?? []
        followUps = try c.decodeIfPresent([FollowUp].self, forKey: .followUps) ?? []
    }
}

// decodeLine decodes one line from oxd. replies takes the decoder of the
// request a reply answers out of the connection's record. It returns nil for
// a line the app does not read, and throws for a line that is not JSON-RPC.
func decodeLine(_ line: Data, replies: @escaping @Sendable (RequestID) -> ReplyDecoder?) throws -> Inbound? {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    decoder.userInfo[repliesKey] = ReplyLookup(take: replies)
    return try decoder.decode(Line.self, from: line).inbound
}

private let repliesKey = CodingUserInfoKey(rawValue: "replies")!

private final class ReplyLookup: Sendable {
    let take: @Sendable (RequestID) -> ReplyDecoder?
    init(take: @escaping @Sendable (RequestID) -> ReplyDecoder?) { self.take = take }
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
        guard let decode = (decoder.userInfo[repliesKey] as? ReplyLookup)?.take(id) else {
            inbound = nil
            return
        }
        if let error = try c.decodeIfPresent(RPCError.self, forKey: .error) {
            inbound = .reply(id, error.code == RPCError.worktreeUnsaved ? .unsavedWork(error.message) : .failure(error.message))
            return
        }
        do {
            inbound = .reply(id, try decode(c.superDecoder(forKey: .result)))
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
        case "workspace/renamed":
            let p = try params(RenamedParams.self)
            return .event(.workspaceRenamed(p.workspaceID, name: p.name))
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
            return .event(.sessionConfigured(p.sessionID, p.settings, pending: p.pending, error: p.error))
        case "session/archived", "session/unarchived":
            return .event(.sessionArchived(try params(SessionID.self).sessionID, method == "session/archived"))
        case "session/pinned", "session/unpinned":
            return .event(.sessionPinned(try params(SessionID.self).sessionID, method == "session/pinned"))
        case "session/paused", "session/resumed":
            return .event(.sessionPaused(try params(SessionID.self).sessionID, method == "session/paused"))
        case "session/follow_ups":
            let p = try params(FollowUpsParams.self)
            return .event(.sessionFollowUps(p.sessionID, p.followUps, error: p.error))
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

// ImageResult is the image payload of session/image and session/read_file.
// JSONDecoder reads its base64 data; mime_type must name a declared image type.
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

private struct SessionID: Decodable {
    let sessionID: String
    enum CodingKeys: String, CodingKey { case sessionID = "session_id" }
}

private struct ConfiguredParams: Decodable {
    let sessionID: String
    let settings: Settings
    let pending: ModelEffort?
    let error: String?

    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case pending, error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionID = try c.decode(String.self, forKey: .sessionID)
        settings = try Settings(from: decoder)
        pending = try c.decodeIfPresent(ModelEffort.self, forKey: .pending)
        error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

private struct FollowUpsParams: Decodable {
    let sessionID: String
    let followUps: [FollowUp]
    let error: String?

    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case followUps = "follow_ups"
        case error
    }
}

private struct WorkspaceID: Decodable {
    let workspaceID: String
    enum CodingKeys: String, CodingKey { case workspaceID = "workspace_id" }
}

private struct RenamedParams: Decodable {
    let workspaceID: String
    let name: String?
    enum CodingKeys: String, CodingKey {
        case workspaceID = "workspace_id"
        case name
    }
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
    let sessionID: String
    let label: String
    let directory: String
    let worktree: String?
    let state: SessionState
    let turnStartedAt: Date?
    let child: Session.Child?
    let archived: Bool?
    let pinned: Bool?
    let paused: Bool?
    let unread: Int64?
    let sidebarRecency: Int64?
    let processStarts: [Date]?
    let pending: ModelEffort?
    let harness: String
    let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case sessionID = "session_id"
        case createdAt = "created_at"
        case sidebarRecency = "sidebar_recency"
        case processStarts = "process_starts"
        case turnStartedAt = "turn_started_at"
        case label, directory, worktree, state, child, archived, pinned, paused, unread, pending, harness
    }

    func session(in workspaceID: String) -> Session {
        Session(
            id: sessionID, workspaceID: workspaceID, label: label, directory: directory, worktree: worktree,
            state: state, turnStartedAt: turnStartedAt,
            child: child, archived: archived ?? false, pinned: pinned ?? false, paused: paused ?? false,
            unread: unread, sidebarRecency: sidebarRecency, processStarts: processStarts ?? [], pending: pending,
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
        let name: String?
        let sessions: [SessionFields]
        enum CodingKeys: String, CodingKey {
            case workspaceID = "workspace_id"
            case path, name, sessions
        }
    }

    let workspaces: [Entry]

    var listing: Listing {
        Listing(
            workspaces: workspaces.map { Workspace(id: $0.workspaceID, path: $0.path, name: $0.name) },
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
        case type, text, error, state, input, result, images, usage, context, processes
        case sidebarRecency = "sidebar_recency"
        case turnStartedAt = "turn_started_at"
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
            self = .prompt(
                try Input(from: decoder), sidebarRecency: try c.decodeIfPresent(Int64.self, forKey: .sidebarRecency),
                turnStartedAt: try c.decodeIfPresent(Date.self, forKey: .turnStartedAt))
        case "prompt_queued":
            self = .promptQueued(try Input(from: decoder))
        case "prompt_cancelled":
            self = .promptCancelled(
                messageID: try c.decodeIfPresent(String.self, forKey: .messageID),
                error: try c.decodeIfPresent(String.self, forKey: .error))
        case "text_delta":
            self = .textDelta(try c.decode(String.self, forKey: .text))
        case "reasoning_delta":
            self = .reasoningDelta(try c.decode(String.self, forKey: .text))
        case "tool_use":
            let tool = try c.decode(String.self, forKey: .toolName)
            var strings: [String: String] = [:]
            if let input = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: .input) {
                for key in input.allKeys {
                    if let value = try? input.decode(String.self, forKey: key) { strings[key.stringValue] = value }
                }
            }
            self = .toolUse(
                id: try c.decode(String.self, forKey: .toolUseID), tool: tool, input: compactInput(tool, strings),
                command: toolCommand(tool, strings))
        case "tool_result":
            let outcome = try c.decode(Outcome.self, forKey: .result)
            self = .toolResult(
                id: try c.decode(String.self, forKey: .toolUseID), isError: outcome.isError, text: outcome.text,
                images: try c.decodeIfPresent([String].self, forKey: .images) ?? [])
        case "state":
            self = .state(
                try c.decode(SessionState.self, forKey: .state),
                turnStartedAt: try c.decodeIfPresent(Date.self, forKey: .turnStartedAt))
        case "result":
            let outcome = try c.decode(Outcome.self, forKey: .result)
            self = .result(isError: outcome.isError, text: outcome.text)
        case "exited":
            self = .exited(try c.decode(String.self, forKey: .error))
        case "parked":
            self = .parked
        case "usage":
            self = .usage(try c.decode([UsageWindow].self, forKey: .usage))
        case "context":
            self = .context(try c.decodeIfPresent(ContextUsage.self, forKey: .context))
        case "processes":
            self = .processes(try c.decode([ShellProcess].self, forKey: .processes))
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

// Ur's and Pi's tools, shown by the name of Claude Code's matching tool.
private let harnessLabels = [
    "shell": "Bash", "view_image": "View",
    "bash": "Bash", "read": "Read", "edit": "Edit", "write": "Write", "grep": "Grep", "find": "Glob", "ls": "LS",
]

let oxShellTool = "mcp__ox__shell"
let oxProcessTool = "mcp__ox__shell_process"

// The input field that summarizes a tool call ahead of the known fields, by
// the tool's name, Ox's tools without their prefix.
let subjectField = [
    "Bash": "description", oxShellTool: "description",
    "send_message": "text", "create_session": "title", "create_top_level_session": "title",
]

// The fields that summarize other tools, in the web client's order.
private let subjectFields = [
    "command", "file_path", "pattern", "path", "Path", "url", "query", "prompt", "description", "skill", "name",
]

// pathFields are the input fields that hold a path: Claude Code's, Pi's and
// agy's.
private let pathFields: Set<String> = ["file_path", "path", "Path"]

// fileTools are the labels of the tools whose path field names a file the
// file viewer opens: Claude Code's and Pi's under their shared labels, and
// agy's.
private let fileTools: Set<String> = ["Read", "Edit", "Write", "View", "read_file", "write_file", "edit_file"]

// ToolSummary is what a tool call's row shows after its label: a line of
// text, or a path field as the call gave it, with whether the call is a file
// tool whose path the file viewer opens. The path stays raw, so a link opens
// the file the call named, and shows by its label.
public enum ToolSummary: Sendable, Equatable {
    case text(String)
    case path(String, opens: Bool)

    // line is the summary as one line of text, a path cut as other text is.
    public var line: String {
        switch self {
        case .text(let text): text
        case .path(let path, _): firstLine(of: path)
        }
    }

    // label is how a path shows: its whole first nonblank line, trimmed.
    public static func label(_ path: String) -> String { wholeLine(of: path) }
}

// toolLabel is the name a tool call shows: Ur's and Pi's tools by their
// Claude Code names, Ox's tools in PascalCase, and every other tool as it
// arrives.
func toolLabel(_ tool: String, _ ox: OxTools) -> String {
    if tool == oxShellTool { return "Shell" }
    if tool == oxProcessTool { return "Shell process" }
    if let label = harnessLabels[tool] { return label }
    guard let name = ox.name(of: tool) else { return tool }
    return name.split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined()
}

// toolSymbols are the SF Symbols of tool calls by their labels.
private let toolSymbols = [
    "Bash": "terminal", "Shell": "terminal", "Shell process": "terminal", "Read": "doc.text", "Edit": "pencil", "Write": "square.and.pencil",
    "Grep": "magnifyingglass", "Glob": "folder", "LS": "folder", "View": "photo",
    "WebFetch": "globe", "WebSearch": "globe", "Skill": "sparkles", "AskUserQuestion": "questionmark.bubble",
    "TodoWrite": "checklist",
    "SendMessage": "paperplane", "ReadSession": "text.bubble", "ListSessions": "list.bullet",
    "ListModels": "list.bullet", "CreateSession": "plus.bubble", "CreateTopLevelSession": "plus.bubble",
    "ArchiveSession": "archivebox", "UnarchiveSession": "archivebox",
]

// toolSymbol is the SF Symbol a tool call's row shows, by the call's label.
func toolSymbol(_ tool: String, _ ox: OxTools) -> String {
    toolSymbols[toolLabel(tool, ox)] ?? "wrench.and.screwdriver"
}

// toolSummary is the first nonblank line of what a tool call acts on: from
// the tool's subject field, a known field, or else the string fields by name,
// the first that has one. A path field's line is whole; any other is cut to
// 120 characters. input holds the call's string fields.
func toolSummary(_ tool: String, _ input: [String: String], _ ox: OxTools) -> ToolSummary {
    if tool == oxProcessTool, let action = toolCommand(tool, input) { return .text(action) }
    let specific = subjectField[tool] ?? subjectField[ox.name(of: tool) ?? tool]
    let fields = (specific.map { [$0] } ?? []) + subjectFields + input.keys.sorted()
    for field in fields {
        guard let value = input[field] else { continue }
        if pathFields.contains(field) {
            if !wholeLine(of: value).isEmpty { return .path(value, opens: fileTools.contains(toolLabel(tool, ox))) }
        } else {
            let line = firstLine(of: value)
            if !line.isEmpty { return .text(line) }
        }
    }
    return .text("")
}

// compactInput is what a tool row keeps of a call's string fields, decided
// without the catalog: a path field whole, since its link opens the raw
// path, and every other field's line as toolSummary reads it. A call
// that may be send_message or create_session, named so with or without an
// mcp__<server>__ prefix, keeps its recipient and text whole, since its row
// shows them as a message.
func compactInput(_ tool: String, _ input: [String: String]) -> [String: String] {
    let named = { (name: String) in tool == name || (tool.hasPrefix("mcp__") && tool.hasSuffix("__" + name)) }
    let whole: Set<String> =
        if named("send_message") { ["to", "text"] } else if named("create_session") { ["name", "message"] } else { [] }
    var compact: [String: String] = [:]
    for (field, value) in input {
        compact[field] =
            whole.contains(field) || pathFields.contains(field) ? value : firstLine(of: value)
    }
    return compact
}

// toolCommand is a shell call's command or process action. Bash and its
// aliases are kept for old transcripts.
func toolCommand(_ tool: String, _ input: [String: String]) -> String? {
    if tool == oxProcessTool, let action = input["action"] {
        return [action, input["process_id"]].compactMap { $0 }.joined(separator: " ")
    }
    return tool == oxShellTool || harnessLabels[tool, default: tool] == "Bash" ? input["command"] : nil
}
