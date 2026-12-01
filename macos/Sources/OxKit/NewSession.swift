import Foundation

// NewSession is the new-session sheet, from when the user opens it until the
// session is created, the user cancels, or its workspace is removed.
// sessionID is the ID the creation sends, so a retry after a lost reply finds
// the session it made.
public struct NewSession: Sendable, Equatable {
    // Phase is editing, with the last creation's error, or creating, with the
    // request in flight and the selection when it was sent.
    public enum Phase: Sendable, Equatable {
        case editing(error: String?)
        case creating(RequestID, from: String?)
    }

    // Repository is whether the workspace is in a git repository: unknown
    // while workspace/get is pending, with its request, or nil while the link
    // is down, and then known.
    public enum Repository: Sendable, Equatable {
        case unknown(RequestID?)
        case known(Bool)
    }

    public internal(set) var sessionID: String
    public internal(set) var form: NewSessionForm
    public internal(set) var repository: Repository
    public internal(set) var phase: Phase

    // offersWorktree is whether the sheet offers the worktree choice: the
    // workspace is in a repository.
    public var offersWorktree: Bool { repository == .known(true) }

    public var creating: Bool {
        if case .creating = phase { true } else { false }
    }

    public var error: String? {
        if case .editing(let error) = phase { error } else { nil }
    }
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
    public var text = ""
    // images are the images attached to the first prompt.
    public internal(set) var images: [Attachment] = []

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

    // blank is whether the text holds only whitespace and no image is
    // attached.
    public var blank: Bool { images.isEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}
