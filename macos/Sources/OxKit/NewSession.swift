import Foundation

// NewSession is the new-session draft's settings, from when the user starts it
// until its session is created or its workspace is removed. sessionID is the
// ID the creation sends, so a retry after a lost reply finds the session it
// made; the draft's text, images, error, and creation live in the store's
// chat for that ID.
public struct NewSession: Sendable, Equatable {
    // Repository is whether the workspace is in a git repository: unknown
    // while workspace/get is pending, with its request, or nil while the link
    // is down, and then known.
    public enum Repository: Sendable, Equatable {
        case unknown(RequestID?)
        case known(Bool)
    }

    // The logical draft stays the same when moving it gives it a new session ID.
    let id = UUID()
    public internal(set) var sessionID: String
    public internal(set) var form: NewSessionForm
    public internal(set) var repository: Repository

    // offersWorktree is whether the draft offers the worktree choice: the
    // workspace is in a repository.
    public var offersWorktree: Bool { repository == .known(true) }
}

// NewSessionForm is what the user chooses for a new session. The model
// changes only through choose, which keeps the effort valid for it.
public struct NewSessionForm: Sendable, Equatable {
    public var workspaceID: String
    public private(set) var harness: String
    public private(set) var model: String
    public var effort: String
    public var permissionMode: String
    public var worktree = true

    public init(workspaceID: String, defaults: Catalog.Defaults) {
        self.workspaceID = workspaceID
        harness = defaults.harness
        model = defaults.model
        effort = defaults.effort
        permissionMode = defaults.permissionMode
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
