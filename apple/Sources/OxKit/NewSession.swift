import Foundation

// NewSession is a new-session draft's settings, from when the user starts it
// until its session is created, the user discards it, or its workspace is
// removed. The draft's text, images, error, and creation live in the store's
// chat under its ID.
public struct NewSession: Sendable, Equatable, Identifiable {
    // id keys the draft's chat. A session's ID is a number, so none equals it.
    public let id: String

    public internal(set) var form: NewSessionForm

    init(id: String = "draft-\(UUID().uuidString)", form: NewSessionForm) {
        self.id = id
        self.form = form
    }
}

// NewSessionForm is what the user chooses for a new session.
public struct NewSessionForm: Sendable, Equatable, Codable {
    // workspaceID is the workspace's path, where the session starts.
    public var workspaceID: String
    // harness and picks are what the session will start on, once the harness
    // says what it offers. Until then, the picks are what the user last saw
    // picked, if anything.
    public internal(set) var harness: String
    public internal(set) var picks = Picks()
    public var mode = ApprovalMode.yolo
    // pull is the address of the pull request the session is for, if any.
    public internal(set) var pull: String?
}

// draftLabel is a listed draft's title in the sidebar: the first line of its
// prompt that holds more than whitespace, or New Session for images alone.
func draftLabel(_ text: String) -> String {
    let line = text.split(whereSeparator: \.isNewline).lazy
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .first { !$0.isEmpty }
    return line ?? "New Session"
}
