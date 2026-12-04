import Foundation

// Outgoing is the prompt the app has taken from the composer, with its local
// identity for the view, text, and images.
public struct Outgoing: Sendable, Equatable {
    public let id: String
    public let text: String
    public let images: [Attachment]

    // request is the session/send that sends this prompt to the session.
    func request(_ sessionID: String) -> Request {
        .sessionSend(sessionID, text: text, images: images.map(\.data))
    }
}

// Sent is a prompt oxd accepted, until the harness takes or drops it.
public struct Sent: Sendable, Equatable {
    public let messageID: String
    public let prompt: Outgoing
}

// ChatRequest is the one request the app has in flight for a session. A send,
// a configuration, and a Stop exclude one another, so oxd receives them in the
// order the user made them. A send and the draft's creation hold their prompt;
// a configuration holds its patch.
public enum ChatRequest: Sendable, Equatable {
    case send(RequestID, Outgoing)
    case configure(RequestID, SettingsPatch)
    case interrupt(RequestID)
    case create(RequestID, Outgoing)

    var id: RequestID {
        switch self {
        case .send(let id, _), .configure(let id, _), .interrupt(let id), .create(let id, _): id
        }
    }
}

// Chat is the app's side of one session: its unsent images, its accepted
// prompt, its request in flight, the error the composer shows, and the
// unsent answers to its approvals and the answers on the way. The unsent text
// is the store's, kept apart so typing redraws only what reads the text, and
// each method that moves the prompt takes it. A chat lasts for the app's
// life, so switching sessions and reconnecting keep the text and the answers.
// The new-session draft's chat is keyed by NewSession.chatKey, and moves to
// the session's ID once oxd answers its creation.
public struct Chat: Sendable, Equatable {
    // images are the images attached to the draft.
    public internal(set) var images: [Attachment] = []
    // Each load belongs to this chat, even when a draft moves to a different
    // workspace or its first session is created.
    var imageLoads: Set<UUID> = []
    public var isLoadingImages: Bool { !imageLoads.isEmpty }
    public internal(set) var request: ChatRequest?
    public internal(set) var sent: Sent?
    public var outgoing: Outgoing? {
        switch request {
        case .send(_, let prompt), .create(_, let prompt): prompt
        default: sent?.prompt
        }
    }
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
    // prompt's local ID and the approvals answered. Each send or answer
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
    mutating func take(_ draft: inout String, id: String = UUID().uuidString) -> Outgoing {
        let prompt = Outgoing(id: id, text: draft, images: images)
        sent = nil
        draft = ""
        images = []
        return prompt
    }

    // restore returns the prompt to draft and the images, its text and images
    // ahead of anything typed or attached since.
    mutating func restore(_ prompt: Outgoing, to draft: inout String) {
        draft = draft.isEmpty ? prompt.text : prompt.text + "\n" + draft
        images = prompt.images + images
    }

    mutating func taken(_ messageID: String?) {
        if let sent, sent.messageID == messageID { self.sent = nil }
    }

    mutating func dropped(_ messageID: String?, draft: inout String) {
        guard let sent, sent.messageID == messageID else { return }
        self.sent = nil
        restore(sent.prompt, to: &draft)
    }

    // reconcile settles the sent prompt by what a snapshot shows: queued
    // keeps it, taken ends it, and absent means oxd dropped it, which
    // restores it to draft.
    mutating func reconcile(queued: Set<String>, taken: Set<String>, draft: inout String) {
        guard let sent else { return }
        if queued.contains(sent.messageID) { return }
        if taken.contains(sent.messageID) { self.sent = nil } else { dropped(sent.messageID, draft: &draft) }
    }

    // While a send is in flight, a queued input is either our prompt or an
    // input that got there first, in which case oxd refuses our send.
    public func pendingPrompt(queued: [Input]) -> Outgoing? {
        switch request {
        case .send(_, let prompt), .create(_, let prompt):
            return queued.isEmpty ? prompt : nil
        default:
            guard let sent, !queued.contains(where: { $0.messageID == sent.messageID }) else { return nil }
            return sent.prompt
        }
    }
}
