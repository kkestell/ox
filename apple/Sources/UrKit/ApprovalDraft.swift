import Foundation

/// An approval's unsent answer: the reply typed on its card. Deny sends the reply as the reason the
/// agent reads.
public struct ApprovalDraft: Sendable, Equatable {
    public var reply = ""

    public init() {}

    /// Whether the reply holds more than whitespace.
    public var replied: Bool { !reason.isEmpty }

    var reason: String { reply.trimmingCharacters(in: .whitespacesAndNewlines) }
}
