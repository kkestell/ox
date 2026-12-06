import Foundation

// NewSession is a new-session draft's settings, from when the user starts it
// until its session is created, the user discards it, or its workspace is
// removed. The draft's text, images, error, and creation live in the store's
// chat under its ID.
public struct NewSession: Sendable, Equatable, Identifiable {
    // id keys the draft's chat. Its "-" is outside base58, so no session ID
    // equals it.
    public let id: String

    // Repository is whether the workspace is in a git repository: unknown
    // until workspace/get answers.
    public enum Repository: Sendable, Equatable {
        case unknown
        case known(Bool)
    }

    public internal(set) var form: NewSessionForm
    public internal(set) var repository: Repository

    init(id: String = "draft-\(UUID().uuidString)", form: NewSessionForm) {
        self.id = id
        self.form = form
        repository = .unknown
    }

    // offersWorktree is whether the draft offers the worktree choice: the
    // workspace is in a repository.
    public var offersWorktree: Bool { repository == .known(true) }
}

// NewSessionForm is what the user chooses for a new session. The model
// changes only through choose, which keeps the effort valid for it.
public struct NewSessionForm: Sendable, Equatable, Codable {
    public var workspaceID: String
    public private(set) var harness: String
    public private(set) var model: String
    public var effort: String
    public var permissionMode: String
    public var worktree = true

    enum CodingKeys: String, CodingKey {
        case workspaceID = "workspace_id"
        case harness, model, effort
        case permissionMode = "permission_mode"
        case worktree
    }

    public init(workspaceID: String, defaults: Catalog.Defaults) {
        self.workspaceID = workspaceID
        harness = defaults.harness
        model = defaults.settings.model
        effort = defaults.settings.effort
        permissionMode = defaults.settings.permissionMode
    }

    // choose picks a harness's model. The effort stays when the new model
    // offers it, else becomes the model's first, else empty.
    public mutating func choose(harness: String, model: String, in catalog: Catalog) {
        self.harness = harness
        self.model = model
        let efforts = efforts(in: catalog)
        if !efforts.contains(where: { $0.id == effort }) { effort = efforts.first?.id ?? "" }
    }

    // efforts are the chosen model's effort levels.
    public func efforts(in catalog: Catalog) -> [Option] {
        catalog.harnesses[harness]?.models.first { $0.id == model }?.efforts ?? []
    }
}

// draftLabel is a listed draft's title in the sidebar: the first line of its
// prompt that holds more than whitespace, or New Session for images alone.
func draftLabel(_ text: String) -> String {
    let line = text.split(whereSeparator: \.isNewline).lazy
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .first { !$0.isEmpty }
    return line ?? "New Session"
}
