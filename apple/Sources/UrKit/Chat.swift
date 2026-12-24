import Foundation

// Outgoing is the prompt the app has taken from the composer, with its local
// identity for the view, text, and images.
public struct Outgoing: Sendable, Equatable {
    public let id: String
    public let text: String
    public let images: [Attachment]
}

// Submit is how a prompt goes to a session: sent, which steers a working
// turn; queued as a follow-up for after the turn; or sent in place of the
// turn, which stops it.
public enum Submit: Sendable, Equatable {
    case send, queue, stopAndSend
}

// FollowUp is a prompt urd holds for after the session's turn. images are its
// stored images' IDs.
public struct FollowUp: Sendable, Equatable, Identifiable {
    public let id: Int
    public let text: String
    public let images: [String]

    init(_ prompt: Prompt) {
        id = prompt.id
        text = prompt.message.text
        images = prompt.message.images
    }
}

// ChatRequest is the one request the app has in flight for a session. A send,
// a configuration, and a Stop exclude one another, so urd receives them in the
// order the user made them. A send and the draft's creation hold their prompt;
// a configuration holds its change.
public enum ChatRequest: Sendable, Equatable {
    case send(Outgoing, Submit)
    case configure(SettingChange)
    case interrupt
    case create(Outgoing)
}

// AttachTarget is what an image load attaches to when it finishes: the
// chat's draft, or one opening of a follow-up's editor, by its edit.
public enum AttachTarget: Sendable, Equatable {
    case draft
    case followUp(edit: UUID)
}

// FollowUpDraft is the user's unsaved changes to a follow-up, by its ID:
// its text, nil until edited, the stored images removed, and the images
// added. edit tells this opening of the editor from any other.
public struct FollowUpDraft: Sendable, Equatable {
    public let id: Int
    let edit = UUID()
    public internal(set) var text: String?
    public internal(set) var removed: [String] = []
    public internal(set) var added: [Attachment] = []

    init(id: Int) {
        self.id = id
    }

    // retained are row's stored images the user has not removed.
    func retained(of row: FollowUp) -> [String] { row.images.filter { !removed.contains($0) } }

    // changes is whether the draft changes row and leaves it text or an image.
    func changes(_ row: FollowUp) -> Bool {
        let retained = retained(of: row)
        let text = text ?? row.text
        guard !isWhitespace(text) || !retained.isEmpty || !added.isEmpty else { return false }
        return text != row.text || retained != row.images || !added.isEmpty
    }
}

// FollowUpWork is what the user does to the follow-ups: editing one, saving
// an edit, or removing one, with the editor that stays open meanwhile.
public enum FollowUpWork: Sendable, Equatable {
    case editing(FollowUpDraft)
    case saving(FollowUpDraft)
    case removing(Int, editing: FollowUpDraft?)

    // editor is the open editor's draft.
    public var editor: FollowUpDraft? {
        switch self {
        case .editing(let draft), .saving(let draft): draft
        case .removing(_, let draft): draft
        }
    }
}

// FollowUpEditor is the open follow-up editor as the composer shows it: the
// queued row, the user's changes, and whether it takes changes now, which it
// does unless a save or a removal is in flight.
public struct FollowUpEditor: Sendable, Equatable {
    public let row: FollowUp
    public let draft: FollowUpDraft
    public let editable: Bool

    public var text: String { draft.text ?? row.text }

    // retained are the row's stored images the user has not removed.
    public var retained: [String] { draft.retained(of: row) }
}

// Chat is the app's side of one session: its unsent images, its request in
// flight, the error the composer shows, the unsent answers to its approvals
// and the answers on the way, and the user's work on its follow-ups. The
// unsent text is the store's, kept apart so typing redraws only what reads
// the text, and each method that moves the prompt takes it. A chat lasts for
// the app's life, so switching sessions and reconnecting keep the text and
// the answers. A new-session draft's chat is keyed by the draft's ID, and
// moves to the session's ID once urd answers its creation.
public struct Chat: Sendable, Equatable {
    public internal(set) var images: [Attachment] = []
    // Each load belongs to this chat, even when a draft moves to a different
    // workspace or its first session is created, and attaches to its target.
    var imageLoads: [UUID: AttachTarget] = [:]
    public var isLoadingImages: Bool { !imageLoads.isEmpty }
    public internal(set) var request: ChatRequest?
    // error is the last request's error, or why images were not attached.
    public internal(set) var error: String?
    // drafts are the unsent answers to approvals, by approval ID.
    public internal(set) var drafts: [String: ApprovalDraft] = [:]
    public enum ApprovalAnswer: Sendable, Equatable {
        case sending
        case accepted
    }

    // answering holds each sent answer, whose approval stays hidden, until
    // urd ends the approval or refuses the answer, or the connection drops.
    public internal(set) var answering: [String: ApprovalAnswer] = [:]
    public internal(set) var followUpWork: FollowUpWork?
    // followUpError is why the last follow-up edit or removal failed, or why
    // the editor closed.
    public internal(set) var followUpError: String?

    // acting is the IDs of what the user sent and answered: the local ID of
    // the prompt in flight, unless it is queued for later, and the approvals
    // answered. Each send or answer adds an ID to it; everything else only
    // removes.
    public var acting: Set<String> {
        var ids = Set(answering.keys)
        switch request {
        case .send(let prompt, let submit) where submit != .queue: ids.insert(prompt.id)
        case .create(let prompt): ids.insert(prompt.id)
        default: break
        }
        return ids
    }

    public init() {}

    // sendable is whether draft holds more than whitespace or the chat an
    // image.
    public func sendable(_ draft: String) -> Bool {
        !images.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // pending is the change in flight, if the request is a configuration.
    public var pending: SettingChange? {
        if case .configure(let change) = request { change } else { nil }
    }

    // take moves draft and the images into a new outgoing prompt.
    mutating func take(_ draft: inout String, id: String = UUID().uuidString) -> Outgoing {
        let prompt = Outgoing(id: id, text: draft, images: images)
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

    // editFollowUp changes the open editor's draft while it takes changes.
    mutating func editFollowUp(_ change: (inout FollowUpDraft) -> Void) {
        guard case .editing(var draft) = followUpWork else { return }
        change(&draft)
        followUpWork = .editing(draft)
    }

    // addToFollowUp changes the draft of edit's editor while it stays open,
    // a removal in flight included, and returns whether it did.
    mutating func addToFollowUp(_ edit: UUID, _ change: (inout FollowUpDraft) -> Void) -> Bool {
        switch followUpWork {
        case .editing(var draft) where draft.edit == edit:
            change(&draft)
            followUpWork = .editing(draft)
        case .saving(var draft) where draft.edit == edit:
            change(&draft)
            followUpWork = .saving(draft)
        case .removing(let row, var draft?) where draft.edit == edit:
            change(&draft)
            followUpWork = .removing(row, editing: draft)
        default:
            return false
        }
        return true
    }

    // pendingPrompt is the new-session draft's prompt on its way. A
    // session's queued prompts come only from urd, so only a draft shows it.
    public var pendingPrompt: Outgoing? {
        if case .create(let prompt) = request { prompt } else { nil }
    }
}
