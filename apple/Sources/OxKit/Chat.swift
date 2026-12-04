import Foundation

// Outgoing is the prompt the app has taken from the composer for a session/send,
// its text and images, from the moment it is taken until the harness takes it,
// it drops, or oxd refuses it.
public struct Outgoing: Sendable, Equatable {
    public let id: String
    public let text: String
    public let images: [Attachment]

    // request is the session/send that sends this prompt to the session.
    func request(_ sessionID: String) -> Request {
        .sessionSend(sessionID, messageID: id, text: text, images: images.map(\.data))
    }
}

// ChatRequest is the one request the app has in flight for a session. A send,
// a configuration, and a Stop exclude one another, so oxd receives them in the
// order the user made them, and the pending change exists only while its
// request does. A creation is the new-session draft's session/create, whose
// outgoing prompt is sent once oxd has made the session.
public enum ChatRequest: Sendable, Equatable {
    case send(RequestID)
    case configure(RequestID, SettingsPatch)
    case interrupt(RequestID)
    case create(RequestID)

    var id: RequestID {
        switch self {
        case .send(let id), .configure(let id, _), .interrupt(let id), .create(let id): id
        }
    }
}

// Chat is the app's side of one session: its unsent images, its prompt on
// the way, its request in flight, the error the composer shows, and the
// unsent answers to its approvals and the answers on the way. The unsent text
// is the store's, kept apart so typing redraws only what reads the text, and
// each method that moves the prompt takes it. A chat lasts for the app's
// life, so switching sessions and reconnecting keep the text and the answers.
// The new-session draft's chat is keyed by the session ID its creation sends,
// and becomes the session's chat once oxd makes it.
public struct Chat: Sendable, Equatable {
    // images are the images attached to the draft.
    public internal(set) var images: [Attachment] = []
    // Each load belongs to this chat, even when a draft moves to a different
    // workspace or its first session is created.
    var imageLoads: Set<UUID> = []
    public var isLoadingImages: Bool { !imageLoads.isEmpty }
    public internal(set) var request: ChatRequest?
    public internal(set) var outgoing: Outgoing?
    // error is the last request's error, or why images were not attached.
    public internal(set) var error: String?
    // drafts are the unsent answers to approvals, by approval ID.
    public internal(set) var drafts: [String: ApprovalDraft] = [:]
    public enum ApprovalAnswer: Sendable, Equatable {
        case sending(RequestID)
        case accepted
    }

    // Keep each answer hidden until oxd ends the approval. Only an answer
    // still waiting on its reply can be cut off.
    public internal(set) var answering: [String: ApprovalAnswer] = [:]

    // acting is the IDs of what the user sent and answered: the outgoing
    // prompt's message ID and the approvals answered. Each send or answer
    // adds an ID to it; everything else only removes.
    public var acting: Set<String> {
        var ids = Set(answering.keys)
        if let outgoing { ids.insert(outgoing.id) }
        return ids
    }

    public init() {}

    // sendable is whether draft holds more than whitespace or the chat an
    // image.
    public func sendable(_ draft: String) -> Bool {
        !images.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // pending is the change in flight, if the request is a configuration.
    public var pending: SettingsPatch? {
        if case .configure(_, let patch) = request { patch } else { nil }
    }

    // take moves draft and the images into a new outgoing prompt.
    mutating func take(_ draft: inout String, id: String = newID()) -> Outgoing {
        let prompt = Outgoing(id: id, text: draft, images: images)
        outgoing = prompt
        draft = ""
        images = []
        return prompt
    }

    // restore returns the outgoing prompt to draft and the images, its text
    // and images ahead of anything typed or attached since.
    mutating func restore(_ draft: inout String) {
        guard let prompt = outgoing else { return }
        outgoing = nil
        draft = draft.isEmpty ? prompt.text : prompt.text + "\n" + draft
        images = prompt.images + images
    }

    // reconcile settles the outgoing prompt by what a snapshot shows: queued
    // keeps it, taken ends it, and absent means oxd dropped it, which
    // restores it to draft.
    mutating func reconcile(queued: Set<String>, taken: Set<String>, draft: inout String) {
        guard let prompt = outgoing else { return }
        if queued.contains(prompt.id) { return }
        if taken.contains(prompt.id) { outgoing = nil } else { restore(&draft) }
    }
}

private let base58 = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")

// newID is 8 random bytes in Bitcoin's base58, the form oxd takes for a
// client's message_id and session_id: each leading zero byte is a "1", and the
// rest is the number in base 58.
func newID() -> String {
    encodeID(.random(in: .min ... .max))
}

func encodeID(_ number: UInt64) -> String {
    var value = number
    var digits: [Character] = []
    while value > 0 {
        digits.append(base58[Int(value % 58)])
        value /= 58
    }
    return String(repeating: "1", count: number.leadingZeroBitCount / 8) + String(digits.reversed())
}
