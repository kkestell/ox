import Foundation
import Observation
import UniformTypeIdentifiers
import os

private let logger = Logger(subsystem: "com.kkestell.ox", category: "store")

// Link is the store's connection to oxd. Only a live connection can send
// requests. A dial in progress leaves the link down.
public enum Link {
    case down(error: String?)
    case up(Connection)
}

// TranscriptLoad is the selected session's transcript. While loading, the
// previous transcript, from before a reconnect, stays shown.
public enum TranscriptLoad: Sendable {
    case none
    case loading(String, previous: LiveTranscript?)
    case failed(String, String)
    case live(String, LiveTranscript)

    // shown is the transcript the detail shows: the live one, or while
    // loading the previous one, so one view shows the session across a
    // reload.
    public var shown: (id: String, transcript: LiveTranscript)? {
        switch self {
        case .live(let id, let transcript), .loading(let id, let transcript?): (id, transcript)
        default: nil
        }
    }
}

// SettingMenu is one of a session's settings as a menu: its choices, the
// current one, and whether it can change now. A current value the catalog no
// longer offers is one of the choices.
public struct SettingMenu: Sendable, Equatable {
    public let field: SettingsPatch.Field
    public let title: String
    public let choices: [Option]
    public let current: String
    // pending is whether a change to this setting is in flight.
    public let pending: Bool
    public let enabled: Bool
}

// StoredImage is one stored image's load. The views that show the image
// observe it alone, so a load that ends redraws only them.
@MainActor
@Observable
public final class StoredImage {
    public internal(set) var load: ImageLoad?
}

// ImageLoad is a stored image the transcript shows: loading, loaded with its
// type, or refused.
public enum ImageLoad: Sendable, Equatable {
    case loading
    case loaded(Data, UTType)
    case failed(String)
}

// Loaded is a reply the file browser shows: its value, or why oxd refused
// it.
public enum Loaded<Value: Sendable & Equatable>: Sendable, Equatable {
    case value(Value)
    case failed(String)
}

// OpenRouterKey is whether oxd has an OpenRouter API key stored, or the
// change to it in flight: saving starts only from absent and removing only
// from present.
public enum OpenRouterKey: Sendable, Equatable {
    case absent
    case present
    case saving
    case removing

    // settled is the stored state once the change in flight is done.
    var settled: OpenRouterKey {
        switch self {
        case .saving: .present
        case .removing: .absent
        default: self
        }
    }

    // reverted is the stored state the change in flight started from.
    var reverted: OpenRouterKey {
        switch self {
        case .saving: .absent
        case .removing: .present
        default: self
        }
    }
}

// FileTarget is what a file browser request lists or reads.
private enum FileTarget: Hashable {
    case folder(String)
    case file(String)
    case changes

    // isRead is whether the target is a file's contents, needed whether or
    // not the tree is shown.
    var isRead: Bool {
        if case .file = self { true } else { false }
    }
}

// Pending is what a request in flight settles. Its reply, or the lost
// connection, goes to the settle method of the workflow named here.
private enum Pending: Equatable {
    case listing
    case catalog
    case skills
    case iphone
    case openRouter
    // transcript is the selected session's session/get.
    case transcript
    // chat is the session's send, configuration, or Stop.
    case chat(String)
    // followUp is the session's follow-up edit or removal.
    case followUp(String)
    // stopProcess is a stop of a shell process, apart from its session's
    // chat, so it never holds up a send or Stop.
    case stopProcess
    case answer(String, approval: String)
    case markRead(MarkRead)
    // repository and creation are a new-session draft's workspace/get and
    // session/create, by the draft's ID.
    case repository(String)
    case creation(String)
    case action(ListAction)
    case file(FileTarget)
    // changes is a session/list_changes for the session named, kept across a
    // selection change so at most one runs at a time.
    case changes(String)
    case image(String)
}

// Outcome is how a request ended: by oxd's reply, or unanswered when the
// connection was lost.
private enum Outcome {
    case reply(Reply)
    case lost
}

private let lostConnection = "lost connection to oxd"
// lostStopAndSend is a Stop and send the lost connection cut off, which may
// have stopped the turn and sent the prompt.
private let lostStopAndSend = "Connection lost. Check the transcript after reconnecting before sending again."
// followUpGone is why the follow-up editor closed: oxd no longer holds the
// follow-up, as it says in followUpGoneReply.
private let followUpGone = "Follow-up is no longer queued; edits weren't sent"
private let followUpGoneReply = "follow-up is no longer queued"

// NoticeKey is what a notification stands for: an approval a session waits
// on, or a session's latest unread turn. A later turn's notice replaces the
// session's earlier one.
public enum NoticeKey: Sendable, Hashable {
    case approval(String)
    case turn(String)

    public var identifier: String {
        switch self {
        case .approval(let id): "approval-\(id)"
        case .turn(let id): "turn-\(id)"
        }
    }
}

// Notice is a notification: a session waits on an approval, or has an unread
// turn.
public struct Notice: Sendable, Equatable {
    public let sessionID: String
    public let key: NoticeKey
    public let title: String
    public let body: String
}

// MarkRead is a session/mark_read in flight: the session and the position the
// user has seen through.
public struct MarkRead: Sendable, Hashable {
    public let session: String
    public let through: Int64
}

// ListAction is a sidebar request in flight, by its target.
public enum ListAction: Sendable, Hashable {
    case archive(String)
    case unarchive(String)
    case pin(String)
    case unpin(String)
    case rename(String)
    case destroy(String)
    case resume(String)
    case addWorkspace
    case removeWorkspace(String)
    case renameWorkspace(String)

    var target: String? {
        switch self {
        case .archive(let id), .unarchive(let id), .pin(let id), .unpin(let id), .rename(let id), .destroy(let id),
            .resume(let id), .removeWorkspace(let id), .renameWorkspace(let id):
            id
        case .addWorkspace: nil
        }
    }

    // hides is whether the target leaves the sidebar while the request is in
    // flight.
    var hides: Bool {
        switch self {
        case .destroy, .removeWorkspace: true
        default: false
        }
    }
}

// Confirmation is the question waiting on the user before a destructive
// action.
public enum Confirmation: Sendable, Equatable {
    case destroy(String)
    case removeWorkspace(String)
    // archive asks to archive the session anyway, discarding the work in its
    // worktree that oxd gave as the reason it refused.
    case archive(String, reason: String)
}

// Renaming is the Rename prompt: what it renames, the text it opened with,
// and the text typed in it.
public struct Renaming: Sendable, Equatable {
    public enum Target: Sendable, Equatable {
        case session(String)
        // workspace carries the folder name an empty name falls back to.
        case workspace(String, folder: String)
    }

    // maxLength is oxd's limit on a session title and a workspace name, in
    // Unicode scalars after trimming (internal/server/title.go).
    static let maxLength = 48

    public let target: Target
    let opening: String
    public fileprivate(set) var text: String

    init(target: Target, text: String) {
        self.target = target
        opening = text
        self.text = text
    }

    // changed is whether oxd would store something other than the opening
    // text, so an untouched prompt never overwrites a name changed since.
    var changed: Bool { trimmed(text) != trimmed(opening) }

    // canRename is whether oxd takes the text: one line of at most maxLength
    // once trimmed. A session's title must hold more than whitespace, while
    // an empty workspace name clears its name.
    public var canRename: Bool {
        let name = trimmed(text)
        guard name.unicodeScalars.count <= Self.maxLength, !name.unicodeScalars.contains(where: { $0 == "\n" || $0 == "\r" })
        else { return false }
        switch target {
        case .session: return !name.isEmpty
        case .workspace: return true
        }
    }

    // trimmed trims what Go's strings.TrimSpace does, Unicode's White_Space
    // property, as internal/server/create.go's checkTitle and
    // checkWorkspaceName trim. Foundation's whitespace set also holds
    // characters such as U+200B, which oxd keeps.
    private func trimmed(_ text: String) -> String {
        let scalars = text.unicodeScalars
        guard let first = scalars.firstIndex(where: { !$0.properties.isWhitespace }),
            let last = scalars.lastIndex(where: { !$0.properties.isWhitespace })
        else { return "" }
        return String(scalars[first...last])
    }
}

// Notifier shows a Notice outside the app, and takes it back.
@MainActor
public protocol Notifier {
    func post(_ notice: Notice)
    func withdraw(_ key: NoticeKey)
}

// Store owns everything the app shows, and applies oxd's lines in the order
// oxd sent them, on the main actor. docs/dev/architecture.md's "SwiftUI client"
// section describes its workflows.
//
// requests records what each request in flight settles. Its reply, or the
// lost connection, goes to that workflow's settle method, which applies
// either to the workflow's state. A request whose state the store discards
// and may ask for again is forgotten, so its late reply changes nothing.
@MainActor
@Observable
public final class Store {
    public private(set) var link: Link = .down(error: nil)
    public private(set) var listing: Listing?
    public private(set) var selection: Selection?
    // selectionGroup is the group of the sidebar row the user last chose,
    // which tells the selection's rows apart when it shows in two groups.
    private var selectionGroup: SidebarGroup?
    public private(set) var transcript: TranscriptLoad = .none
    public private(set) var catalog: Catalog?
    // oxTools are Ox's MCP tools, which name none until the catalog arrives.
    public var oxTools: OxTools { catalog?.oxTools ?? .none }
    // skills are the user's skills as of the skill/list asked for when a
    // draft last became a slash token, and none until it replies.
    public private(set) var skills: [Skill] = []
    // iphone is oxd's pairing code as of the last iphone/pairing or
    // iphone/unpair reply.
    public private(set) var iphone: Loaded<IPhonePairing>?
    // openRouterKey is whether oxd has an OpenRouter API key, as of the last
    // openrouter/get reply and the changes made since, and openRouterError
    // why oxd refused the last change, until the key's state is read again.
    public private(set) var openRouterKey: Loaded<OpenRouterKey>?
    public private(set) var openRouterError: String?
    // openRouterBusy is whether an openrouter/get, set, or clear is in
    // flight, during which the key can be neither saved nor removed.
    public private(set) var openRouterBusy = false
    // section is the part of the session list the sidebar shows.
    public var section: SidebarSection = .workspaces
    // collapsed are the workspaces the user closed in the sidebar.
    public private(set) var collapsed: Set<SidebarGroup> = []
    // openFamilies are the session rows whose children the user showed.
    public private(set) var openFamilies: Set<SidebarRow> = []
    // chats is each session's chat, from the user's first action on it.
    public private(set) var chats: [String: Chat] = [:]
    // texts is each session's unsent text, apart from its chat, so a
    // keystroke redraws only the views that read the text.
    private var texts: [String: String] = [:]
    // frontmost is whether the app shows the selection to the user, which the
    // app reports: on Mac, whether the main window is the key window; on
    // iPhone, whether the scene is active. An approval for the session the
    // user is looking at posts no notice, and a turn's notice posts only while
    // this is false. A session the user sees is marked read.
    public var frontmost = false {
        didSet { if frontmost != oldValue { markSeen() } }
    }
    // newSessions are the new-session drafts, oldest first.
    public private(set) var newSessions: [NewSession] = []
    // draftLabels are the sidebar titles of the drafts it lists: those whose
    // prompt holds more than whitespace or an image, or is being created.
    // Kept apart from texts, a keystroke redraws the sidebar only when a
    // draft's title changes.
    public private(set) var draftLabels: [String: String] = [:]
    // actions are the sidebar requests in flight. Like marking and
    // openRouterBusy, it is observed apart from requests, so a request
    // coming and going redraws only the views that show it.
    public private(set) var actions: Set<ListAction> = []
    // marking are the session/mark_read requests in flight. A session whose
    // listed unread position one covers shows read meanwhile.
    public private(set) var marking: Set<MarkRead> = []
    // failure is the alert's message: why oxd refused an action.
    public private(set) var failure: String?
    // archiveWarnings are why archives left worktrees behind, oldest first,
    // each shown until the user acknowledges it.
    public private(set) var archiveWarnings: [String] = []
    // confirmation is the question waiting on the user.
    public private(set) var confirmation: Confirmation?
    // renaming is the Rename prompt, while it shows.
    public private(set) var renaming: Renaming?
    // images are the selected session's stored images the transcript has
    // shown, by image ID, loaded on demand. Each is observed on its own.
    @ObservationIgnored private var images: [String: StoredImage] = [:]
    // shownImage is the file the stored image open at full size is written
    // to, in a temporary folder of its own, for Quick Look to show.
    public private(set) var shownImage: URL?
    // folders are the selected session's folders the file tree has listed,
    // by path relative to its directory, "" for the directory itself; a
    // folder not yet listed is missing. Each listing is in fileOrder.
    public private(set) var folders: [String: Loaded<[FolderEntry]>] = [:]
    // expanded are the folders the file tree shows open.
    public private(set) var expanded: Set<String> = []
    // openFile is the path of the selected session's file shown, and
    // fileContent its contents, nil until it is read.
    public private(set) var openFile: String?
    public private(set) var fileContent: Loaded<FileContent>?
    // changes are the selected session's changes the file tree colors its
    // rows with, nil until they are listed.
    public private(set) var changes: Loaded<GitChanges>?
    // showingFileTree is whether the file tree is on screen. The selected
    // session's folders and changes are listed only while it is.
    public private(set) var showingFileTree = false

    // requests are the requests in flight on the connection, by what each
    // settles.
    @ObservationIgnored private var requests: [RequestID: Pending] = [:]
    @ObservationIgnored private var retry: Task<Void, Never>?
    // unsentFiles are the file browser's requests that wait for the next
    // connection.
    @ObservationIgnored private var unsentFiles: Set<FileTarget> = []
    // refetch are the file browser's requests asked for again while in
    // flight, each sent once more when its reply arrives.
    @ObservationIgnored private var refetch: Set<FileTarget> = []
    @ObservationIgnored private let dial: @MainActor () async throws -> Connection
    // reader dials and then applies the connection's lines; nil while no
    // dial or connection is in progress.
    @ObservationIgnored private var reader: Task<Void, Never>?
    // pace is how long reader waits after each apply before taking the
    // lines read meanwhile, so a burst costs at most one view update per pace.
    private static let pace: Duration = .milliseconds(50)
    @ObservationIgnored private let retryDelay: Duration
    @ObservationIgnored private let notifier: (any Notifier)?
    // notified holds each notice posted and not yet withdrawn, and its
    // session.
    @ObservationIgnored private var notified: [NoticeKey: String] = [:]
    // draftFolder keeps the drafts across launches, and saved is what it
    // holds.
    @ObservationIgnored private let draftFolder: DraftFolder?
    @ObservationIgnored private var saved: [SavedDraft] = []

    // init starts with the drafts draftFolder holds that still hold text or
    // an image. Each asks whether its workspace is in a repository once it
    // shows.
    public init(
        dial: @escaping @MainActor () async throws -> Connection, retryDelay: Duration,
        notifier: (any Notifier)? = nil, drafts draftFolder: DraftFolder? = nil
    ) {
        self.dial = dial
        self.retryDelay = retryDelay
        self.notifier = notifier
        self.draftFolder = draftFolder
        saved = draftFolder?.load() ?? []
        for draft in saved {
            var chat = Chat()
            chat.images = draft.images
            guard chat.sendable(draft.text) else { continue }
            newSessions.append(NewSession(id: draft.id, form: draft.form))
            texts[draft.id] = draft.text
            chats[draft.id] = chat
            relabel(draft.id)
        }
    }

    public convenience init(pairing: Pairing, retryDelay: Duration, drafts: DraftFolder? = nil) {
        self.init(dial: { try await OxKit.dial(pairing) }, retryDelay: retryDelay, drafts: drafts)
    }

    public func start() {
        guard reader == nil else { return }
        retry?.cancel()
        retry = nil
        reader = Task { [weak self, dial] in
            do {
                let connection = try await dial()
                guard !Task.isCancelled else { return }
                self?.connected(connection)
                while let lines = await connection.next() {
                    self?.apply(lines, from: connection)
                    try await Task.sleep(for: Store.pace)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self?.failedToConnect(error)
            }
        }
    }

    public func suspend() {
        retry?.cancel()
        retry = nil
        reader?.cancel()
        reader = nil
        if case .up(let connection) = link {
            link = .down(error: nil)
            failRequests()
            connection.cancel()
        } else {
            link = .down(error: nil)
        }
    }

    // failedToConnect shows why a dial failed and schedules the next, unless
    // the Mac does not pair with the iPhone, which no later dial changes.
    private func failedToConnect(_ error: any Error) {
        reader = nil
        #if os(macOS)
        switch error {
        case LaunchError.starting, DialError.notListening:
            // An oxd that is not listening yet is no failure, so the link
            // stays down without an error.
            link = .down(error: nil)
        default:
            link = .down(error: "\(error)")
        }
        #else
        link = .down(error: "\(error)")
        #endif
        if error is Unpaired { return }
        scheduleRetry()
    }

    private func scheduleRetry() {
        let delay = retryDelay
        retry = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.start()
        }
    }

    private func disconnected(_ reason: String) {
        reader = nil
        link = .down(error: reason)
        failRequests()
        scheduleRetry()
    }

    // connected asks the new connection for the lists, and again for what
    // waited on the lost one.
    private func connected(_ connection: Connection) {
        link = .up(connection)
        ask(.workspaceList, for: .listing)
        ask(.harnessList, for: .catalog)
        if let draft = shownNewSession, draft.repository == .unknown { askRepository(draft.id) }
        for (id, image) in images where image.load == .loading {
            ask(.sessionImage(selectedSession!, imageID: id), for: .image(id))
        }
        for target in unsentFiles { fetch(target) }
        if let selectedSession {
            transcript = .loading(selectedSession, previous: transcript.shown?.transcript)
            ask(.sessionGet(selectedSession), for: .transcript)
        }
    }

    // ask sends request on the live connection, recording what its reply
    // settles. While the link is down it sends nothing and returns false.
    @discardableResult
    private func ask(_ request: Request, for pending: Pending) -> Bool {
        guard let connection else { return false }
        requests[connection.send(request)] = pending
        return true
    }

    private func asking(_ pending: Pending) -> Bool {
        requests.values.contains(pending)
    }

    // forget drops the requests in flight for what the store discarded, so
    // their replies settle nothing.
    private func forget(_ discarded: (Pending) -> Bool) {
        requests = requests.filter { !discarded($0.value) }
    }

    // settle hands a reply to the workflow its request settles.
    private func settle(_ id: RequestID, _ reply: Reply) {
        guard let pending = requests.removeValue(forKey: id) else { return }
        settle(pending, .reply(reply))
    }

    private func settle(_ pending: Pending, _ outcome: Outcome) {
        switch pending {
        case .listing: settleListing(outcome)
        case .catalog: settleCatalog(outcome)
        case .skills: settleSkills(outcome)
        case .iphone: settleIPhone(outcome)
        case .openRouter: settleOpenRouter(outcome)
        case .transcript: settleTranscript(outcome)
        case .chat(let id): settleChat(id, outcome)
        case .followUp(let id): settleFollowUp(id, outcome)
        case .stopProcess: settleStopProcess(outcome)
        case .answer(let id, let approval): settleAnswer(id, approval, outcome)
        case .markRead(let mark): settleMarkRead(mark, outcome)
        case .repository(let id): settleRepository(id, outcome)
        case .creation(let id): settleCreation(id, outcome)
        case .action(let action): settleAction(action, outcome)
        case .file(let target): settleFile(target, outcome)
        case .changes(let session): settleFile(.changes, outcome, current: session == selectedSession)
        case .image(let id): settleImage(id, outcome)
        }
    }

    // failRequests settles every request in flight as lost, since the
    // connection that would answer them is gone. Accepted answers end too:
    // the next connection's session/get shows the approvals still waiting.
    private func failRequests() {
        let lost = requests.values
        requests = [:]
        for pending in lost { settle(pending, .lost) }
        for (id, chat) in chats where !chat.answering.isEmpty {
            chats[id]!.answering.removeAll()
        }
    }

    // selectedSession is the selected session's ID, nil while a draft or
    // nothing is selected.
    public var selectedSession: String? {
        if case .session(let id) = selection { id } else { nil }
    }

    // select selects a session, or none, and loads its transcript, showing
    // previous until it loads.
    public func select(_ id: String?, previous: Transcript? = nil) {
        select(item: id.map(Selection.session), previous: previous)
    }

    // select(item:) selects a session or draft, or none. The previous
    // session's transcript, images, and files are dropped, with their
    // requests, except a changes listing in flight, which runs to its end and
    // whose reply is ignored. Its open follow-up editor closes unless a save
    // or removal is in flight. A draft left with nothing in it ends, with any
    // image it is loading. A shown draft whose repository is unknown asks
    // about it, and a shown file tree lists the selected session's.
    private func select(item: Selection?, previous: Transcript? = nil) {
        guard item != selection else { return }
        let left = selection
        if case .session(let id) = left, case .editing = chats[id]?.followUpWork {
            chats[id]!.followUpWork = nil
        }
        selection = item
        selectionGroup = nil
        images = [:]
        dismissImage()
        folders = [:]
        expanded = []
        openFile = nil
        fileContent = nil
        changes = nil
        unsentFiles = []
        refetch = []
        forget {
            switch $0 {
            case .transcript, .image, .file: true
            default: false
            }
        }
        if case .newSession(let id) = left, draftLabels[id] == nil {
            dropNewSession(id)
        }
        switch item {
        case .session(let id):
            transcript = .loading(id, previous: previous.map(LiveTranscript.init))
            ask(.sessionGet(id), for: .transcript)
        case .newSession(let id):
            transcript = .none
            if newSession(id)?.repository == .unknown { askRepository(id) }
        case nil:
            transcript = .none
        }
        refreshFiles()
    }

    // settleTranscript shows the selected session's loaded transcript, and
    // settles its chat by it: answers and drafts for approvals no longer
    // held end, and follow-up work on a follow-up no longer queued ends. A
    // load the lost connection cut off is asked for again on the next.
    private func settleTranscript(_ outcome: Outcome) {
        guard case .loading(let session, _) = transcript, case .reply(let reply) = outcome else { return }
        switch reply {
        case .transcript(let loaded):
            transcript = .live(session, LiveTranscript(loaded))
            defer { markSeen() }
            let held = Set(loaded.approvals.map(\.id))
            if var chat = chats[session] {
                chat.drafts = chat.drafts.filter { held.contains($0.key) }
                chat.answering = chat.answering.filter { held.contains($0.key) }
                chats[session] = chat
            }
            reconcileFollowUpWork(session, loaded.followUps)
        case .failure(let message): transcript = .failed(session, message)
        default: break
        }
    }

    // select(row) selects the session or draft of a sidebar row, and that
    // row.
    public func select(row: SidebarRow?) {
        select(item: row?.item)
        selectionGroup = row?.group
    }

    // selectedRow is the selection's row in the sidebar: the one the user
    // chose while it shows, otherwise its first shown row. A chosen row the
    // section stops showing stays selected, so on iPhone the session stays
    // open.
    public var selectedRow: SidebarRow? {
        guard selection != nil else { return nil }
        return selectedRow(in: shownOrder)
    }

    // selectedRow(in) is the selected row, given the rows the sidebar shows.
    private func selectedRow(in rows: [SidebarRow]) -> SidebarRow? {
        guard let selection else { return nil }
        let chosen = selectionGroup.map { SidebarRow(group: $0, item: selection) }
        if let chosen, rows.contains(chosen) { return chosen }
        return rows.first { $0.item == selection } ?? chosen
    }

    public func toggleCollapsed(_ group: SidebarGroup) {
        if collapsed.remove(group) == nil { collapsed.insert(group) }
    }

    // toggleFamily shows or hides the sessions beneath a session's row.
    public func toggleFamily(_ row: SidebarRow) {
        if openFamilies.remove(row) == nil { openFamilies.insert(row) }
    }

    // hidden are the workspaces and sessions the sidebar leaves out while
    // their removal is in flight.
    public var hidden: Set<String> {
        Set(actions.filter(\.hides).compactMap(\.target))
    }

    // shownWorkspaces are the workspaces not being removed, by name.
    public var shownWorkspaces: [Workspace] {
        listing.map { OxKit.shownWorkspaces($0, hidden: hidden) } ?? []
    }

    // sessionGroups is what the sidebar lists.
    public var sessionGroups: SessionGroups {
        guard let listing else { return .empty }
        return OxKit.sessionGroups(
            listing, drafts: newSessions.filter { draftLabels[$0.id] != nil }, hidden: hidden)
    }

    // shownOrder is the rows the sidebar shows, from top to bottom.
    private var shownOrder: [SidebarRow] {
        sidebarOrder(sessionGroups, section: section, collapsed: collapsed, open: openFamilies)
    }

    // sidebarNeighbors are the shown rows above and below the selected one,
    // or the last and first shown ones when the selection is not shown.
    public var sidebarNeighbors: (previous: SidebarRow?, next: SidebarRow?) {
        let order = shownOrder
        guard let at = selectedRow(in: order).flatMap({ order.firstIndex(of: $0) }) else {
            return (order.last, order.first)
        }
        func row(_ index: Int) -> SidebarRow? { order.indices.contains(index) ? order[index] : nil }
        return (row(at - 1), row(at + 1))
    }

    public func selectNext() { if let row = sidebarNeighbors.next { select(row: row) } }
    public func selectPrevious() { if let row = sidebarNeighbors.previous { select(row: row) } }

    public func chat(_ id: String) -> Chat { chats[id] ?? Chat() }

    // draft is the session's unsent text.
    public func draft(_ id: String) -> String { texts[id] ?? "" }

    // setDraft changes the session's unsent text. A draft that becomes a
    // slash token asks for the skills, so the menu that opens reflects the
    // skills directory as it is then.
    public func setDraft(_ id: String, _ text: String) {
        let opening = slashToken(draft(id)) == nil && slashToken(text) != nil
        texts[id] = text
        draftChanged(id)
        if opening { askSkills(id) }
    }

    // askSkills asks oxd for the skills when the session's draft is a slash
    // token and its harness offers skills. Until the reply, the menu offers
    // no skills, since one listed before may have been deleted.
    private func askSkills(_ id: String) {
        guard slashToken(draft(id)) != nil, offersSkills(id) else { return }
        skills = []
        forget { $0 == .skills }
        ask(.skillList, for: .skills)
    }

    private func settleSkills(_ outcome: Outcome) {
        switch outcome {
        case .reply(.skills(let new)): skills = new
        case .reply(.failure(let message)): logger.error("skill/list: \(message, privacy: .public)")
        default: break
        }
    }

    // loadIPhone asks oxd for its pairing code when the link is up and no
    // request is pending.
    public func loadIPhone() {
        if !asking(.iphone) { ask(.iphonePairing, for: .iphone) }
    }

    // unpairIPhones has oxd replace its pairing, which disconnects every
    // iPhone until it scans the new code, when the link is up and no request
    // is pending.
    public func unpairIPhones() {
        if !asking(.iphone) { ask(.iphoneUnpair, for: .iphone) }
    }

    private func settleIPhone(_ outcome: Outcome) {
        switch outcome {
        case .reply(.iphone(let new)): iphone = .value(new)
        case .reply(.failure(let message)): iphone = .failed(message)
        default: break
        }
    }

    // loadOpenRouterKey asks oxd whether it has an OpenRouter API key when
    // the link is up and no request is pending.
    public func loadOpenRouterKey() {
        guard !openRouterBusy else { return }
        openRouterBusy = ask(.openRouterGet, for: .openRouter)
    }

    // saveOpenRouterKey stores key in oxd, showing it stored at once.
    public func saveOpenRouterKey(_ key: String) {
        guard !openRouterBusy, openRouterKey == .value(.absent), connection != nil else { return }
        openRouterError = nil
        openRouterKey = .value(.saving)
        openRouterBusy = ask(.openRouterSet(key), for: .openRouter)
    }

    // removeOpenRouterKey removes oxd's key, showing it gone at once.
    public func removeOpenRouterKey() {
        guard !openRouterBusy, openRouterKey == .value(.present), connection != nil else { return }
        openRouterError = nil
        openRouterKey = .value(.removing)
        openRouterBusy = ask(.openRouterClear, for: .openRouter)
    }

    // settleOpenRouter applies the reply to openrouter/get, or settles the
    // change in flight: done keeps it, and a refusal or the lost connection
    // returns the key to the state before it.
    private func settleOpenRouter(_ outcome: Outcome) {
        openRouterBusy = false
        switch (outcome, openRouterKey) {
        case (.reply(.openRouter(let set)), _):
            openRouterKey = .value(set ? .present : .absent)
            openRouterError = nil
        case (.reply(.done), .value(let key)?):
            openRouterKey = .value(key.settled)
        case (.reply(.failure(let message)), .value(let key)?) where key != key.reverted:
            openRouterKey = .value(key.reverted)
            openRouterError = message
        case (.reply(.failure(let message)), _):
            openRouterKey = .failed(message)
        case (.lost, .value(let key)?) where key != key.reverted:
            openRouterKey = .value(key.reverted)
            openRouterError = lostConnection
        default:
            break
        }
    }

    // offeredSkills are the built-in commands and skills the session's draft
    // completes to. Every session offers the built-ins; only a session, or a
    // new-session draft, whose harness offers skills offers skills. oxd runs
    // a built-in over a skill of the same name, so such a skill is left out.
    public func offeredSkills(_ id: String) -> [Skill] {
        let builtins = catalog?.commands ?? []
        let own = offersSkills(id) ? skills.filter { skill in !builtins.contains { $0.name == skill.name } } : []
        return matchingSkills(draft: draft(id), skills: builtins + own)
    }

    // chooseSkill replaces the session's draft with the skill's command.
    public func chooseSkill(_ id: String, _ skill: Skill) {
        setDraft(id, skill.command)
    }

    private func offersSkills(_ id: String) -> Bool {
        guard let harness = newSession(id)?.form.harness ?? session(id)?.harness else { return false }
        return catalog?.harnesses[harness]?.skills ?? false
    }

    // sendable is whether the session's draft holds more than whitespace or
    // an image.
    public func sendable(_ id: String) -> Bool { chat(id).sendable(draft(id)) }

    // attachmentTarget is what images chosen now attach to: the open
    // follow-up editor, if any, or else the draft. A picker takes it when it
    // opens, so its images go where the user chose them for.
    public func attachmentTarget(_ id: String) -> AttachTarget {
        chat(id).followUpWork?.editor.map { .followUp(edit: $0.edit) } ?? .draft
    }

    // beginAttachment starts an image load in the session's chat for target,
    // by default what images attach to now, and returns its completion. A
    // draft that moves brings the load with its chat, and discarding the
    // chat discards its loads. A load for an editor that closed meanwhile is
    // discarded.
    public func beginAttachment(_ id: String, to target: AttachTarget? = nil) -> AttachmentCompletion {
        guard newSession(id) != nil || session(id) != nil else { return { _ in } }
        let load = UUID()
        chats[id, default: Chat()].imageLoads[load] = target ?? attachmentTarget(id)
        return { [weak self] result in
            guard let self, let destination = self.chats.first(where: { $0.value.imageLoads[load] != nil })?.key
            else { return }
            switch self.chats[destination]!.imageLoads.removeValue(forKey: load)! {
            case .draft: self.attach(destination, result)
            case .followUp(let edit): self.attachToFollowUp(destination, edit, result)
            }
        }
    }

    // attachToFollowUp adds images to the editor opening edit while it stays
    // open, or shows why they were refused. oxd checks the follow-up's total
    // size.
    private func attachToFollowUp(_ id: String, _ edit: UUID, _ data: Result<[Data], AttachError>) {
        var refused: AttachError?
        let open = chats[id]!.addToFollowUp(edit) { draft in
            switch data.flatMap({ OxKit.attach($0, to: draft.added) }) {
            case .success(let images): draft.added = images
            case .failure(let error): refused = error
            }
        }
        if open, let refused { chats[id]!.followUpError = refused.message }
    }

    // attach adds images to the session's draft, or shows why they were
    // refused.
    func attach(_ id: String, _ data: Result<[Data], AttachError>) {
        switch data.flatMap({ OxKit.attach($0, to: chat(id).images) }) {
        case .success(let images):
            chats[id, default: Chat()].images = images
            chats[id]!.error = nil
            draftChanged(id)
        case .failure(let error):
            chats[id, default: Chat()].error = error.message
        }
    }

    // detach removes an image from the session's draft.
    public func detach(_ id: String, _ image: String) {
        chats[id]?.images.removeAll { $0.id == image }
        draftChanged(id)
    }

    private func session(_ id: String) -> Session? { listing?.sessions[id] }

    // connection is the link's live connection, or nil unless the link is up.
    private var connection: Connection? {
        if case .up(let connection) = link { connection } else { nil }
    }

    // free is the session and its live transcript when the link is up, the
    // session is not archived, and no request of the session's is in flight.
    private func free(_ id: String) -> (live: LiveTranscript, session: Session)? {
        guard connection != nil, case .live(id, let live) = transcript, let session = session(id), !session.archived,
            chat(id).request == nil
        else { return nil }
        return (live, session)
    }

    // canSubmit is whether the draft can go as submit: nothing is in flight,
    // the draft holds text or images with none loading, and no follow-up
    // editor is open. Queuing and Stop and send also need a session that can
    // be steered. A prompt sent while an approval waits queues behind it. A
    // new-session draft only sends, by creating its session.
    public func canSubmit(_ id: String, _ submit: Submit) -> Bool {
        if newSession(id) != nil { return submit == .send && canCreate(id) }
        guard free(id) != nil else { return false }
        let chat = chat(id)
        guard chat.sendable(draft(id)), !chat.isLoadingImages, chat.followUpWork?.editor == nil else { return false }
        return submit == .send || canSteer(id)
    }

    // canSteer is whether a prompt sent now steers the session's turn: the
    // session works and is not paused.
    public func canSteer(_ id: String) -> Bool {
        isWorking(id) && session(id)?.paused == false
    }

    // canStop is whether the session works and nothing is in flight.
    public func canStop(_ id: String) -> Bool {
        free(id) != nil && isWorking(id)
    }

    // isWorking is whether the session runs a turn or waits on an approval.
    public func isWorking(_ id: String) -> Bool {
        session(id)?.state.isWorking == true
    }

    // canConfigure is whether a setting can change: oxd takes a change in any
    // state, one request at a time.
    public func canConfigure(_ id: String) -> Bool {
        free(id) != nil
    }

    // settings are the settings the session shows: oxd's, with its pending
    // model and effort change and then the change in flight laid over them.
    public func settings(_ id: String) -> Settings? {
        guard case .live(id, let live) = transcript else { return nil }
        var chosen = live.settings
        if let pending = session(id)?.pending {
            chosen.model = pending.model
            chosen.effort = pending.effort
        }
        return chat(id).pending?.applied(to: chosen) ?? chosen
    }

    // usage is the shown session's subscription usage, empty until a turn
    // reports it.
    public func usage(_ id: String) -> [UsageWindow] {
        guard case .live(id, let live) = transcript else { return [] }
        return live.usage
    }

    // context is the shown session's context usage, nil until its harness
    // reports one.
    public func context(_ id: String) -> ContextUsage? {
        guard case .live(id, let live) = transcript else { return nil }
        return live.context
    }

    // settingMenus are the session's model, effort, and permission mode menus.
    // Effort changes only with two or more efforts to choose from.
    public func settingMenus(_ id: String) -> [SettingMenu] {
        guard case .live(id, let live) = transcript, let session = session(id), let settings = settings(id),
            let catalog
        else { return [] }
        let models = catalog.harnesses[session.harness]?.models ?? []
        let efforts = models.first { $0.id == settings.model }?.efforts ?? []
        // A field is pending while its change is in flight, or while oxd holds
        // a change to it for the harness to apply.
        var pending: Set<SettingsPatch.Field> = []
        if let field = chat(id).pending?.field { pending.insert(field) }
        if let change = session.pending {
            if change.model != live.settings.model { pending.insert(.model) }
            if change.effort != live.settings.effort { pending.insert(.effort) }
        }
        let enabled = canConfigure(id)
        func menu(
            _ field: SettingsPatch.Field, _ title: String, _ choices: [Option], _ current: String, _ enabled: Bool
        ) -> SettingMenu {
            let shown = current.isEmpty || choices.contains { $0.id == current }
                ? choices : choices + [Option(id: current, name: current)]
            return SettingMenu(
                field: field, title: title, choices: shown, current: current, pending: pending.contains(field),
                enabled: enabled)
        }
        return [
            menu(.model, "Model", models.map { Option(id: $0.id, name: $0.name) }, settings.model, enabled),
            menu(.effort, "Effort", efforts, settings.effort, enabled && efforts.count >= 2),
            menu(.permissionMode, "Permission Mode", catalog.permissionModes, settings.permissionMode, enabled),
        ]
    }

    // submit takes the draft out of the composer and sends it as submit
    // says. A new-session draft's send creates its session.
    public func submit(_ id: String, _ submit: Submit) {
        if newSession(id) != nil {
            if submit == .send { create(id) }
            return
        }
        guard canSubmit(id, submit) else { return }
        let prompt = chats[id, default: Chat()].take(&texts[id, default: ""])
        dispatch(id, .send(prompt, submit), prompt.request(id, submit))
    }

    // configure changes one setting of the session.
    public func configure(_ id: String, _ patch: SettingsPatch) {
        if canConfigure(id) { dispatch(id, .configure(patch), .sessionConfigure(id, patch)) }
    }

    // interrupt asks the session to stop its turn.
    public func interrupt(_ id: String) {
        if canStop(id) { dispatch(id, .interrupt, .sessionInterrupt(id)) }
    }

    // processes are the shown session's shell processes, nil until its
    // transcript loads.
    public func processes(_ id: String) -> [ShellProcess]? {
        guard case .live(id, let live) = transcript else { return nil }
        return live.processes
    }

    // canStopProcess is whether the link is up and the shown session's
    // current processes hold the process, neither stopping nor finished. oxd
    // answers a stop by publishing the process as stopping, and takes a
    // repeat.
    public func canStopProcess(_ id: String, _ processID: String) -> Bool {
        guard connection != nil, let process = processes(id)?.first(where: { $0.id == processID }) else { return false }
        return process.state != .stopping && !process.finished
    }

    // stopProcess asks oxd to stop one of the session's shell processes. The
    // next processes update shows the outcome.
    public func stopProcess(_ id: String, _ processID: String) {
        if canStopProcess(id, processID) { ask(.sessionStopProcess(id, process: processID), for: .stopProcess) }
    }

    // settleStopProcess raises the alert for a refused stop. A stop the lost
    // connection cut off shows in the next session/get's processes.
    private func settleStopProcess(_ outcome: Outcome) {
        if case .reply(.failure(let message)) = outcome { failure = "Can’t Stop Process: \(message)" }
    }

    // dispatch sends the session's one request in flight.
    private func dispatch(_ id: String, _ chatRequest: ChatRequest, _ request: Request) {
        ask(request, for: .chat(id))
        chats[id, default: Chat()].request = chatRequest
        chats[id]!.error = nil
    }

    // settleChat settles the session's request. A refused or lost send
    // returns its prompt to the draft. An accepted one is oxd's from then
    // on: the transcript shows it queued, taken, or dropped.
    private func settleChat(_ id: String, _ outcome: Outcome) {
        guard let request = chats[id]?.request else { return }
        chats[id]!.request = nil
        func fail(_ message: String) {
            chats[id]!.error = message
            if case .send(let prompt, _) = request { chats[id]!.restore(prompt, to: &texts[id, default: ""]) }
        }
        switch outcome {
        case .reply(.failure(let message)): fail(message)
        case .lost:
            if case .send(_, .stopAndSend) = request { fail(lostStopAndSend) } else { fail(lostConnection) }
        default: break
        }
    }

    // waiting are the live transcript's approvals not yet answered: those with
    // an answer in flight are hidden.
    public func waiting(_ id: String) -> [Approval] {
        guard case .live(id, let live) = transcript else { return [] }
        let answering = chat(id).answering
        return live.approvals.filter { answering[$0.id] == nil }
    }

    // awaiting is the tool calls whose approvals wait on the user.
    public func awaiting(_ id: String) -> Set<String> {
        Set(waiting(id).compactMap(\.toolUseID))
    }

    // workingSince is when the session's turn began, while it runs with its
    // live transcript loaded over the current connection and no tool call
    // unfinished, as the transcript's working row shows it. Offline, the
    // session's state is stale, so no row shows.
    public func workingSince(_ id: String) -> Date? {
        guard case .up = link, let session = session(id), session.state == .running,
            case .live(id, let live) = transcript, !live.toolRunning
        else { return nil }
        return session.turnStartedAt
    }

    // name(of:) is the name a message's sender shows by: its name as a
    // child, as the message or the listing gives it, or else its label.
    public func name(of sender: Sender) -> String {
        sender.name ?? session(sender.id)?.child?.name ?? sender.label
    }

    // directory(of:) is the listed directory of a message's sender, where its
    // relative links start, nil when the sender is not listed.
    public func directory(of sender: Sender) -> String? {
        session(sender.id)?.directory
    }

    // name(of:) is the name a sent message's recipient shows by: a session's
    // name as a child, or else its label or ID, or a new child's name.
    public func name(of recipient: Tool.Message.Recipient) -> String {
        switch recipient {
        case .session(let id): session(id).map { $0.child?.name ?? $0.label } ?? id
        case .child(let name): name
        }
    }

    // draft is the approval's unsent answer, empty until the user changes it.
    public func draft(_ id: String, _ approval: Approval) -> ApprovalDraft {
        chats[id]?.drafts[approval.id] ?? ApprovalDraft(for: approval)
    }

    public func setDraft(_ id: String, _ approval: Approval, _ draft: ApprovalDraft) {
        chats[id, default: Chat()].drafts[approval.id] = draft
    }

    // canAnswer is whether the link is up and the approval waits.
    public func canAnswer(_ id: String, _ approval: Approval) -> Bool {
        connection != nil && waiting(id).contains { $0.id == approval.id }
    }

    // answer sends the user's answer to an approval. The approval leaves the
    // list until oxd replies, and returns with its draft if oxd refuses.
    public func answer(_ id: String, _ approval: Approval, _ response: ApprovalResponse) {
        guard canAnswer(id, approval) else { return }
        ask(.sessionApprove(id, requestID: approval.id, response), for: .answer(id, approval: approval.id))
        chats[id, default: Chat()].answering[approval.id] = .sending
        chats[id]!.error = nil
    }

    // settleAnswer settles an answer oxd accepted or refused, or the lost
    // connection cut off. An answer whose approval ended meanwhile is gone
    // already.
    private func settleAnswer(_ id: String, _ approval: String, _ outcome: Outcome) {
        guard chats[id]?.answering[approval] == .sending else { return }
        switch outcome {
        case .reply(.done):
            chats[id]!.answering[approval] = .accepted
        case .reply(.failure(let message)):
            chats[id]!.answering.removeValue(forKey: approval)
            chats[id]!.error = message
        case .lost:
            chats[id]!.answering.removeValue(forKey: approval)
            chats[id]!.error = lostConnection
        default:
            break
        }
    }

    // front is the session's top approval card.
    public func front(_ id: String) -> Approval? { waiting(id).first }

    // canAllow is whether the approval can be allowed: it is a permission
    // card, not a form, no reply is typed, and the catalog has arrived, so the
    // card shows an Ox tool's whole request.
    public func canAllow(_ id: String, _ approval: Approval) -> Bool {
        catalog != nil && canAnswer(id, approval) && approval.questions == nil && !draft(id, approval).replied
    }

    // allow allows the call with its input unchanged.
    public func allow(_ id: String, _ approval: Approval) {
        guard canAllow(id, approval) else { return }
        answer(id, approval, .allow(updatedInput: .object(approval.input)))
    }

    // deny denies with the typed reply, or declines a form.
    public func deny(_ id: String, _ approval: Approval) {
        guard canAnswer(id, approval) else { return }
        answer(id, approval, approval.questions == nil ? draft(id, approval).denial : FormDraft.decline)
    }

    // MARK: Follow-ups

    // Follow-ups are oxd's: the shown session's live transcript holds them
    // as oxd last sent them. The chat holds the user's work on them, one
    // FollowUpWork at a time: an edit, its save, or a removal, which keeps
    // the editor open meanwhile. Each save or removal is a request settled
    // by settleFollowUp. reconcileFollowUpWork closes an editor whose
    // follow-up oxd no longer holds.

    // followUps are the shown session's follow-ups, in oxd's order.
    public func followUps(_ id: String) -> [FollowUp] {
        guard case .live(id, let live) = transcript else { return [] }
        return live.followUps
    }

    // followUpEditor is the session's open follow-up editor, while oxd still
    // holds its follow-up.
    public func followUpEditor(_ id: String) -> FollowUpEditor? {
        guard let work = chats[id]?.followUpWork, let draft = work.editor,
            let row = followUps(id).first(where: { $0.messageID == draft.id })
        else { return nil }
        let editable = if case .editing = work { true } else { false }
        return FollowUpEditor(row: row, draft: draft, editable: editable)
    }

    // canEditFollowUps is whether the follow-ups take an edit or a removal:
    // the link is up, the session shows and is not archived, and no save or
    // removal is in flight. A waiting approval's card stands apart from the
    // editor, so it blocks neither, as it blocks no send.
    public func canEditFollowUps(_ id: String) -> Bool {
        guard connection != nil, case .live(id, _) = transcript, session(id)?.archived == false else { return false }
        switch chat(id).followUpWork {
        case nil, .editing: return true
        case .saving, .removing: return false
        }
    }

    // canOpenFollowUp is whether an editor can open: the follow-ups take
    // edits and no editor is open.
    public func canOpenFollowUp(_ id: String) -> Bool {
        canEditFollowUps(id) && chat(id).followUpWork == nil
    }

    // openFollowUp opens the editor on one of the session's follow-ups.
    public func openFollowUp(_ id: String, _ row: FollowUp) {
        guard canOpenFollowUp(id), followUps(id).contains(where: { $0.messageID == row.messageID }) else { return }
        chats[id, default: Chat()].followUpWork = .editing(FollowUpDraft(id: row.messageID))
        chats[id]!.followUpError = nil
    }

    // openLastFollowUp opens the editor on the last follow-up, and returns
    // whether it did.
    public func openLastFollowUp(_ id: String) -> Bool {
        guard let last = followUps(id).last, canOpenFollowUp(id) else { return false }
        openFollowUp(id, last)
        return true
    }

    public func editFollowUpText(_ id: String, _ text: String) {
        chats[id]?.editFollowUp { $0.text = text }
    }

    // removeFollowUpImage removes an image from the follow-up being edited:
    // an added one is dropped, and a stored one is removed on save.
    public func removeFollowUpImage(_ id: String, _ imageID: String) {
        chats[id]?.editFollowUp { draft in
            if let index = draft.added.firstIndex(where: { $0.id == imageID }) {
                draft.added.remove(at: index)
            } else if !draft.removed.contains(imageID) {
                draft.removed.append(imageID)
            }
        }
    }

    // cancelFollowUpEdit closes the editor, discarding its changes, unless a
    // request for it is in flight.
    public func cancelFollowUpEdit(_ id: String) {
        if case .editing = chats[id]?.followUpWork { chats[id]!.followUpWork = nil }
    }

    // canSaveFollowUp is whether the editor's changes can be saved: the
    // follow-ups take edits, no image is loading, and the changes make a
    // patch.
    public func canSaveFollowUp(_ id: String) -> Bool {
        guard canEditFollowUps(id), !chat(id).isLoadingImages, let editor = followUpEditor(id), editor.editable
        else { return false }
        return editor.draft.patch(for: editor.row) != nil
    }

    // saveFollowUp sends the editor's changes, keeping it open until oxd
    // replies.
    public func saveFollowUp(_ id: String) {
        guard canSaveFollowUp(id), let editor = followUpEditor(id), let patch = editor.draft.patch(for: editor.row),
            ask(.sessionEditFollowUp(id, messageID: editor.row.messageID, patch), for: .followUp(id))
        else { return }
        chats[id]!.followUpWork = .saving(editor.draft)
        chats[id]!.followUpError = nil
    }

    // removeFollowUp asks oxd to drop one of the session's follow-ups. An
    // open editor stays open meanwhile.
    public func removeFollowUp(_ id: String, _ row: FollowUp) {
        guard canEditFollowUps(id) else { return }
        let editing = chat(id).followUpWork?.editor
        guard ask(.sessionRemoveFollowUp(id, messageID: row.messageID), for: .followUp(id)) else { return }
        chats[id, default: Chat()].followUpWork = .removing(row.messageID, editing: editing)
        chats[id]!.followUpError = nil
    }

    // settleFollowUp settles a save or removal. A saved edit closes the
    // editor. A failed save reopens it, unless oxd no longer holds its
    // follow-up, and a removal returns to the editor it kept open. Either
    // failure shows why.
    private func settleFollowUp(_ id: String, _ outcome: Outcome) {
        guard let work = chats[id]?.followUpWork else { return }
        let error: String? = switch outcome {
        case .reply(.failure(let message)): message
        case .lost: lostConnection
        default: nil
        }
        switch work {
        case .editing:
            break
        case .saving(let draft):
            guard let error else {
                chats[id]!.followUpWork = nil
                return
            }
            let held = followUps(id).contains { $0.messageID == draft.id }
            chats[id]!.followUpWork = held ? .editing(draft) : nil
            chats[id]!.followUpError = error == followUpGoneReply ? followUpGone : error
        case .removing(_, let editing):
            chats[id]!.followUpWork = editing.map(FollowUpWork.editing)
            // A removal that succeeds leaves the error standing, which may
            // say an edit was lost meanwhile.
            if let error { chats[id]!.followUpError = error }
        }
    }

    // reconcileFollowUpWork closes the session's editor when oxd no longer
    // holds its follow-up, and says the edits were not sent. A save in
    // flight is left to its reply.
    private func reconcileFollowUpWork(_ id: String, _ rows: [FollowUp]) {
        guard let work = chats[id]?.followUpWork, let draft = work.editor,
            !rows.contains(where: { $0.messageID == draft.id })
        else { return }
        switch work {
        case .editing:
            chats[id]!.followUpWork = nil
            chats[id]!.followUpError = followUpGone
        case .saving:
            break
        case .removing(let row, _):
            chats[id]!.followUpWork = .removing(row, editing: nil)
            chats[id]!.followUpError = followUpGone
        }
    }

    // MARK: Images

    // loadImage asks oxd for one of the selected session's stored images,
    // unless it is loading or loaded. While the link is down, it is asked for
    // on the next connection.
    public func loadImage(_ id: String) {
        let image = image(id)
        guard let selectedSession, image.load == nil else { return }
        image.load = .loading
        ask(.sessionImage(selectedSession, imageID: id), for: .image(id))
    }

    // settleImage shows a loaded or refused image. A load the lost connection
    // cut off stays loading, to be asked for on the next.
    private func settleImage(_ id: String, _ outcome: Outcome) {
        switch outcome {
        case .reply(.image(let data, let type)): images[id]?.load = .loaded(data, type)
        case .reply(.failure(let message)): images[id]?.load = .failed(message)
        default: break
        }
    }

    // image is the stored image's entry. It is made, not yet loading, the
    // first time a view asks, so the view observes the load from its start.
    public func image(_ id: String) -> StoredImage {
        if let image = images[id] { return image }
        let image = StoredImage()
        images[id] = image
        return image
    }

    // showImage writes a loaded image to a file, named for its type, which
    // Quick Look reads.
    public func showImage(_ id: String) {
        guard case .loaded(let data, let type)? = images[id]?.load else { return }
        dismissImage()
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        let file = folder.appendingPathComponent("Image", conformingTo: type)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: file)
            shownImage = file
        } catch {
            try? FileManager.default.removeItem(at: folder)
            failure = "can't show this image: \(error.localizedDescription)"
        }
    }

    // dismissImage closes the image open at full size and removes its file.
    public func dismissImage() {
        guard let shownImage else { return }
        try? FileManager.default.removeItem(at: shownImage.deletingLastPathComponent())
        self.shownImage = nil
    }

    // MARK: Files

    // setFileTreeShown records whether the file tree is on screen. Coming on
    // screen lists it; leaving drops the listings waiting to be sent.
    public func setFileTreeShown(_ shown: Bool) {
        guard shown != showingFileTree else { return }
        showingFileTree = shown
        if shown {
            refreshFiles()
        } else {
            unsentFiles = unsentFiles.filter(\.isRead)
            refetch = refetch.filter(\.isRead)
        }
    }

    // refreshFiles lists the selected session's directory, each expanded
    // folder, and its changes again, keeping what the tree shows until the
    // new listings arrive.
    private func refreshFiles() {
        fetch(.folder(""))
        for path in expanded { fetch(.folder(path)) }
        fetch(.changes)
    }

    // setExpanded opens or closes a folder in the file tree. An opened folder
    // is listed again.
    public func setExpanded(_ path: String, _ open: Bool) {
        if open {
            expanded.insert(path)
            fetch(.folder(path))
        } else {
            expanded.remove(path)
        }
    }

    // showFile reads a file of the selected session's and shows it.
    public func showFile(_ path: String) {
        guard selectedSession != nil else { return }
        if openFile != path {
            closeFile()
            openFile = path
        }
        fetch(.file(path))
    }

    public func closeFile() {
        openFile = nil
        fileContent = nil
        forget { if case .file(.file) = $0 { true } else { false } }
        unsentFiles = unsentFiles.filter { if case .file = $0 { false } else { true } }
        refetch = refetch.filter { if case .file = $0 { false } else { true } }
    }

    // fetch sends the request for target, a listing only while the file
    // tree is on screen. One already in flight is sent once more when its
    // reply arrives, so a burst of fetches sends at most two. One
    // session/list_changes runs at a time, whichever session it lists. While
    // the link is down, it is sent on the next connection.
    private func fetch(_ target: FileTarget) {
        guard let selectedSession, showingFileTree || target.isRead else { return }
        let inFlight = switch target {
        case .changes: requests.values.contains { if case .changes = $0 { true } else { false } }
        default: asking(.file(target))
        }
        if inFlight {
            refetch.insert(target)
            return
        }
        let sent = switch target {
        case .folder(let path): ask(.sessionListFolder(selectedSession, path: path), for: .file(target))
        case .file(let path): ask(.sessionReadFile(selectedSession, path: path), for: .file(target))
        case .changes: ask(.sessionListChanges(selectedSession), for: .changes(selectedSession))
        }
        if sent { unsentFiles.remove(target) } else { unsentFiles.insert(target) }
    }

    // settleFile shows a listing, a file's contents, or the changes, or why oxd
    // refused it, unless it is for a session no longer selected, and fetches
    // what was asked for meanwhile. Listings and changes equal to those shown
    // are not assigned, so they redraw nothing. A request the lost connection
    // cut off is fetched again, which waits for the next connection.
    private func settleFile(_ target: FileTarget, _ outcome: Outcome, current: Bool = true) {
        let wanted = refetch.remove(target) != nil
        guard case .reply(let reply) = outcome else {
            if current || wanted { fetch(target) }
            return
        }
        if wanted { fetch(target) }
        guard current else { return }
        switch (target, reply) {
        case (.changes, .changes(let new)):
            let loaded = Loaded.value(GitChanges(new))
            if changes != loaded { changes = loaded }
        case (.changes, .failure(let message)):
            if changes != .failed(message) { changes = .failed(message) }
        case (.folder(let path), .folder(let entries)):
            let loaded = Loaded.value(fileOrder(entries))
            if folders[path] != loaded { folders[path] = loaded }
        case (.folder(let path), .failure(let message)):
            if folders[path] != .failed(message) { folders[path] = .failed(message) }
        case (.file, .file(let content)):
            fileContent = .value(content)
        case (.file, .failure(let message)):
            fileContent = .failed(message)
        default:
            break
        }
    }

    // MARK: New session

    // Each new-session draft is a NewSession, its form and whether its
    // workspace is in a repository, and the chat under its ID, its text,
    // images, error, and creation. It asks oxd two things: workspace/get,
    // settled by settleRepository, and session/create, settled by
    // settleCreation. It ends when its session is created, the user discards
    // it, its workspace is gone, or the selection leaves it with nothing in
    // it. The drafts the sidebar lists are saved in draftFolder.

    public func newSession(_ id: String) -> NewSession? {
        newSessions.first { $0.id == id }
    }

    // shownNewSession is the selected draft.
    public var shownNewSession: NewSession? {
        if case .newSession(let id) = selection { newSession(id) } else { nil }
    }

    // creating is whether the draft's creation is in flight.
    public func creating(_ id: String) -> Bool {
        guard newSession(id) != nil, case .create = chats[id]?.request else { return false }
        return true
    }

    // canNewSession is whether a draft can show: the catalog is loaded and a
    // workspace is shown.
    public var canNewSession: Bool {
        catalog != nil && !shownWorkspaces.isEmpty
    }

    // openNewSession shows an empty draft. The selected draft serves while
    // the sidebar does not list it, moving to workspace when one is given.
    // Otherwise a new draft starts in workspace, or else in the selected
    // draft's or session's, or else the first.
    public func openNewSession(workspace: String? = nil) {
        guard canNewSession, let catalog else { return }
        let shown = shownWorkspaces
        if let draft = shownNewSession, draftLabels[draft.id] == nil {
            if let workspace, shown.contains(where: { $0.id == workspace }) {
                var form = draft.form
                form.workspaceID = workspace
                editNewSession(draft.id, form)
            }
            return
        }
        let wanted = workspace ?? shownNewSession?.form.workspaceID
            ?? selectedSession.flatMap { session($0)?.workspaceID }
        let id = shown.first { $0.id == wanted }?.id ?? shown[0].id
        let draft = NewSession(form: NewSessionForm(workspaceID: id, defaults: catalog.defaults))
        newSessions.append(draft)
        select(item: .newSession(draft.id))
    }

    // editNewSession replaces the draft's form while no creation is in
    // flight. A new workspace takes a new question about its repository.
    public func editNewSession(_ id: String, _ form: NewSessionForm) {
        guard let index = newSessions.firstIndex(where: { $0.id == id }), !creating(id) else { return }
        let moved = form.workspaceID != newSessions[index].form.workspaceID
        newSessions[index].form = form
        if moved {
            newSessions[index].repository = .unknown
            askRepository(id)
        }
        saveDrafts()
    }

    // askRepository asks whether the draft's workspace is in a repository,
    // forgetting the question about the workspace it left. While the link is
    // down, connected asks.
    private func askRepository(_ id: String) {
        guard let draft = newSession(id) else { return }
        forget { $0 == .repository(id) }
        ask(.workspaceGet(draft.form.workspaceID), for: .repository(id))
    }

    // settleRepository records whether the draft's workspace is in a
    // repository. When oxd cannot say, as for a workspace removed meanwhile,
    // the session runs in the workspace directory. A question the lost
    // connection cut off stays unknown, to be asked on the next.
    private func settleRepository(_ id: String, _ outcome: Outcome) {
        guard let index = newSessions.firstIndex(where: { $0.id == id }) else { return }
        switch outcome {
        case .reply(.repository(let repository)): newSessions[index].repository = .known(repository)
        case .reply: newSessions[index].repository = .known(false)
        case .lost: break
        }
    }

    // canCreate is whether the draft can create its session: the link is up,
    // the repository is known, the draft holds text or images, and nothing is
    // in flight in its chat.
    public func canCreate(_ id: String) -> Bool {
        guard connection != nil, let draft = newSession(id), case .known = draft.repository else { return false }
        let chat = chat(id)
        return chat.request == nil && chat.sendable(self.draft(id)) && !chat.isLoadingImages
    }

    // create takes the draft's prompt and sends it in session/create with its
    // settings, and a worktree only when the user chose one in a repository.
    public func create(_ id: String) {
        guard canCreate(id), let draft = newSession(id) else { return }
        let form = draft.form
        let prompt = chats[id, default: Chat()].take(&texts[id, default: ""])
        ask(
            .sessionCreate(
                Creation(
                    workspaceID: form.workspaceID, harness: form.harness, model: form.model, effort: form.effort,
                    permissionMode: form.permissionMode, worktree: form.worktree && draft.offersWorktree, prompt: prompt)),
            for: .creation(id))
        chats[id]!.request = .create(prompt)
        chats[id]!.error = nil
        draftChanged(id)
    }

    // settleCreation settles the draft's creation. A new session takes the
    // draft's chat and text. The draft ends, and the session is selected
    // only if the draft is shown. A refusal, or the lost connection, returns
    // the prompt to the draft with the error.
    private func settleCreation(_ id: String, _ outcome: Outcome) {
        guard case .create(let prompt) = chats[id]?.request else { return }
        chats[id]!.request = nil
        func fail(_ message: String) {
            chats[id]!.restore(prompt, to: &texts[id, default: ""])
            chats[id]!.error = message
            draftChanged(id)
        }
        switch outcome {
        case .reply(.created(let sessionID)):
            chats[sessionID] = chats.removeValue(forKey: id)
            texts[sessionID] = texts.removeValue(forKey: id)
            let shown = selection == .newSession(id)
            dropNewSession(id)
            // The session's transcript loads under the composer, with the
            // loading indicator, until session/get answers.
            if shown { select(sessionID) }
        case .reply(.failure(let message)): fail(message)
        case .lost: fail(lostConnection)
        default: break
        }
    }

    // canDiscard is whether the user can discard the draft: no creation is in
    // flight.
    public func canDiscard(_ id: String) -> Bool {
        newSession(id) != nil && !creating(id)
    }

    // discard ends the draft, its text, and its images.
    public func discard(_ id: String) {
        if canDiscard(id) { dropNewSession(id) }
    }

    // dropNewSession ends the draft, its chat, and its requests. A selected
    // draft leaves nothing selected.
    private func dropNewSession(_ id: String) {
        guard newSessions.contains(where: { $0.id == id }) else { return }
        forget { $0 == .repository(id) || $0 == .creation(id) }
        newSessions.removeAll { $0.id == id }
        chats.removeValue(forKey: id)
        texts.removeValue(forKey: id)
        draftLabels.removeValue(forKey: id)
        if selection == .newSession(id) { select(item: nil) }
        saveDrafts()
    }

    // draftChanged lists or unlists the draft by what it now holds, and saves
    // the drafts. A session's ID changes nothing.
    private func draftChanged(_ id: String) {
        guard newSession(id) != nil else { return }
        relabel(id)
        saveDrafts()
    }

    // relabel sets the draft's sidebar title from its prompt, or the prompt
    // being created, or unlists the draft when it holds neither.
    private func relabel(_ id: String) {
        let chat = chat(id)
        let text = draft(id)
        let label: String? =
            if chat.sendable(text) {
                draftLabel(text)
            } else if case .create(let prompt) = chat.request {
                draftLabel(prompt.text)
            } else {
                nil
            }
        if draftLabels[id] != label { draftLabels[id] = label }
    }

    // saveDrafts saves each draft whose prompt holds more than whitespace or
    // an image, when that set changed since the last save.
    private func saveDrafts() {
        guard let draftFolder else { return }
        let drafts = newSessions.compactMap { draft -> SavedDraft? in
            let chat = chat(draft.id)
            let text = self.draft(draft.id)
            return chat.sendable(text) ? SavedDraft(id: draft.id, form: draft.form, text: text, images: chat.images) : nil
        }
        guard drafts != saved else { return }
        do {
            try draftFolder.save(drafts)
            saved = drafts
        } catch {
            logger.error("save drafts: \(error, privacy: .public)")
        }
    }

    // MARK: Sidebar actions

    // busy is whether an action on target is in flight.
    public func busy(_ target: String) -> Bool {
        actions.contains { $0.target == target }
    }

    // family is the session and every session beneath it.
    private func family(_ session: Session) -> [Session] {
        [session] + children(session.id).flatMap(family)
    }

    private func children(_ id: String) -> [Session] {
        listing?.sessions.values.filter { $0.child?.parentID == id } ?? []
    }

    // canArchive is whether the session is not archived, and it and every
    // session beneath it are idle, background, or parked, with no settings
    // change pending.
    public func canArchive(_ id: String) -> Bool {
        session(id)?.archived == false && familyFree(id)
    }

    // available is whether the link is up and nothing on target is in flight.
    private func available(_ target: String) -> Bool { connection != nil && !busy(target) }

    // familyFree is whether the session and every session beneath it are
    // idle, background, or parked, with no settings change pending, as oxd
    // requires to archive.
    private func familyFree(_ id: String) -> Bool {
        guard available(id), let session = session(id) else { return false }
        return family(session).allSatisfy { $0.state.isQuiet && $0.pending == nil }
    }

    // canUnarchive is whether the session is archived and its parent is not.
    public func canUnarchive(_ id: String) -> Bool {
        guard available(id), let session = session(id), session.archived else { return false }
        return session.child.flatMap { self.session($0.parentID)?.archived } != true
    }

    // canPin is whether the session can be pinned or unpinned: it is
    // top-level.
    public func canPin(_ id: String) -> Bool {
        guard available(id), let session = session(id) else { return false }
        return session.child == nil
    }

    // canRename is whether the session can be renamed: it is top-level, as a
    // session that can be pinned is.
    public func canRename(_ id: String) -> Bool { canPin(id) }

    // canDestroy is whether the session has no child sessions.
    public func canDestroy(_ id: String) -> Bool {
        guard available(id), session(id) != nil else { return false }
        return children(id).isEmpty
    }

    // canRemoveWorkspace is whether the workspace has no sessions, archived
    // ones included.
    public func canRemoveWorkspace(_ id: String) -> Bool {
        guard available(id), let order = listing?.order[id] else { return false }
        return order.isEmpty
    }

    public var canAddWorkspace: Bool { connection != nil && !actions.contains(.addWorkspace) }

    private func act(_ request: Request, _ action: ListAction) {
        if ask(request, for: .action(action)) { actions.insert(action) }
    }

    // settleAction ends the action. An archive refused for unsaved work asks
    // to discard it, one that left a worktree behind queues its warning, and
    // a workspace added while the draft shows becomes the draft's workspace.
    // Any other refusal, or the lost connection, raises the alert.
    private func settleAction(_ action: ListAction, _ outcome: Outcome) {
        actions.remove(action)
        switch (action, outcome) {
        case (.archive(let session), .reply(.unsavedWork(let reason))):
            confirmation = .archive(session, reason: reason)
        case (.archive, .reply(.archived(let warning?))):
            archiveWarnings.append(warning)
        case (.addWorkspace, .reply(.workspace(let workspaceID))):
            if let draft = shownNewSession {
                var form = draft.form
                form.workspaceID = workspaceID
                editNewSession(draft.id, form)
            }
        case (_, .reply(.failure(let message))), (_, .reply(.unsavedWork(let message))):
            failure = message
        case (_, .lost):
            failure = lostConnection
        default:
            break
        }
    }

    public func archive(_ id: String) {
        if canArchive(id) { act(.sessionArchive(id, discardChanges: false), .archive(id)) }
    }

    public func unarchive(_ id: String) {
        if canUnarchive(id) { act(.sessionUnarchive(id), .unarchive(id)) }
    }

    public func pin(_ id: String) {
        if canPin(id), session(id)?.pinned == false { act(.sessionPin(id), .pin(id)) }
    }

    public func unpin(_ id: String) {
        if canPin(id), session(id)?.pinned == true { act(.sessionUnpin(id), .unpin(id)) }
    }

    // canResume is whether the session is paused and not archived.
    public func canResume(_ id: String) -> Bool {
        guard available(id), let session = session(id) else { return false }
        return session.paused && !session.archived
    }

    // resume unpauses the session, which takes input from other sessions
    // again.
    public func resume(_ id: String) {
        if canResume(id) { act(.sessionResume(id), .resume(id)) }
    }

    // addWorkspace adds the folder at path as a workspace. One added while
    // the new-session draft shows becomes the draft's workspace.
    public func addWorkspace(path: String) {
        if canAddWorkspace { act(.workspaceCreate(path: path), .addWorkspace) }
    }

    // askToRename opens the Rename prompt on the session's label.
    public func askToRename(_ id: String) {
        if canRename(id), let label = session(id)?.label { renaming = Renaming(target: .session(id), text: label) }
    }

    // canRenameWorkspace is whether the workspace is listed and nothing on it
    // is in flight.
    public func canRenameWorkspace(_ id: String) -> Bool {
        available(id) && listing?.workspaces.contains { $0.id == id } == true
    }

    // askToRenameWorkspace opens the Rename prompt on the workspace's shown
    // name.
    public func askToRenameWorkspace(_ id: String) {
        guard canRenameWorkspace(id), let workspace = listing?.workspaces.first(where: { $0.id == id }) else { return }
        renaming = Renaming(target: .workspace(id, folder: workspace.folderName), text: workspace.displayName)
    }

    public func editRenaming(_ text: String) {
        renaming?.text = text
    }

    // rename closes the Rename prompt and sends its changed text, which oxd
    // trims and checks, if the target can still be renamed. The new name
    // shows when oxd broadcasts it.
    public func rename() {
        guard let prompt = renaming else { return }
        renaming = nil
        guard prompt.canRename, prompt.changed else { return }
        switch prompt.target {
        case .session(let id):
            if canRename(id) { act(.sessionRename(id, title: prompt.text), .rename(id)) }
        case .workspace(let id, _):
            if canRenameWorkspace(id) { act(.workspaceRename(id, name: prompt.text), .renameWorkspace(id)) }
        }
    }

    public func dismissRenaming() {
        renaming = nil
    }

    // dismissRenamingIfGone closes the Rename prompt once the listing no
    // longer holds its target.
    private func dismissRenamingIfGone() {
        guard let target = renaming?.target, let listing else { return }
        let listed =
            switch target {
            case .session(let id): listing.sessions[id] != nil
            case .workspace(let id, _): listing.order[id] != nil
            }
        if !listed { renaming = nil }
    }

    // askToDestroy asks the user to confirm deleting the session.
    public func askToDestroy(_ id: String) {
        if canDestroy(id) { confirmation = .destroy(id) }
    }

    // askToRemoveWorkspace asks the user to confirm removing the workspace.
    public func askToRemoveWorkspace(_ id: String) {
        if canRemoveWorkspace(id) { confirmation = .removeWorkspace(id) }
    }

    // confirm answers the question yes, and acts if the action is still
    // available.
    public func confirm() {
        guard let question = confirmation else { return }
        confirmation = nil
        switch question {
        case .destroy(let id):
            if canDestroy(id) { act(.sessionDestroy(id), .destroy(id)) }
        case .removeWorkspace(let id):
            if canRemoveWorkspace(id) { act(.workspaceRemove(id), .removeWorkspace(id)) }
        case .archive(let id, _):
            // The family is archived already when work written during its
            // archive kept the worktree's folder.
            if familyFree(id) { act(.sessionArchive(id, discardChanges: true), .archive(id)) }
        }
    }

    // dismissConfirmation answers the question no.
    public func dismissConfirmation() {
        confirmation = nil
    }

    public func dismissFailure() {
        failure = nil
    }

    public func dismissArchiveWarning() {
        if !archiveWarnings.isEmpty { archiveWarnings.removeFirst() }
    }

    // Apply consecutive transcript updates together, before the next reply
    // or event can read or replace the live transcript.
    func apply(_ batch: [Inbound], from connection: Connection) {
        guard self.connection === connection else { return }
        var updates: [Update] = []
        func flush() {
            if !updates.isEmpty, case .live(_, let live) = transcript { live.apply(updates) }
            updates.removeAll(keepingCapacity: true)
        }
        for inbound in batch {
            switch inbound {
            case .update(let id, let update):
                if id == selectedSession, changesFiles(update, from: session(id)?.state) { refreshFiles() }
                applyToListing(id, update)
                applyToChat(id, update)
                if id == selectedSession { updates.append(update) }
            case .reply(let id, let reply):
                flush()
                settle(id, reply)
            case .event(let event):
                flush()
                applyEvent(event)
            case .closed(let reason):
                flush()
                disconnected(reason)
            }
        }
        flush()
    }

    // changesFiles is whether update may follow a change to the session's
    // files: a tool's result, or the end of a turn that was running.
    private func changesFiles(_ update: Update, from state: SessionState?) -> Bool {
        switch update {
        case .toolResult: true
        case .state(let new, _): state == .running && new != .running
        default: false
        }
    }

    private func applyToListing(_ id: String, _ update: Update) {
        switch update {
        case .state(let state, let since): listing?.sessions[id]?.show(state, turnStartedAt: since)
        case .parked: listing?.sessions[id]?.show(.parked, turnStartedAt: nil)
        case .prompt(_, let recency, let since):
            if let recency { listing?.sessions[id]?.sidebarRecency = recency }
            if let since { listing?.sessions[id]?.tookPrompt(turnStartedAt: since) }
        case .processes(let rows): listing?.sessions[id]?.processStarts = rows.filter { !$0.finished }.map(\.startedAt)
        default: break
        }
    }

    // notify posts a notice for an approval that arrived live, unless its
    // session is selected and the app is in front.
    private func notify(_ id: String, _ approval: Approval) {
        guard let notifier, let session = session(id), !session.archived, notified[.approval(approval.id)] == nil,
            !(selectedSession == id && frontmost)
        else { return }
        notified[.approval(approval.id)] = id
        notifier.post(
            Notice(
                sessionID: id, key: .approval(approval.id), title: session.label,
                body: "Allow \(approval.label(oxTools))? \(approval.subject(oxTools))"))
    }

    // notifyTurn posts a notice for a turn that arrived live, while the app
    // is not in front. It replaces the session's earlier turn notice.
    private func notifyTurn(_ id: String) {
        guard let notifier, let session = session(id), !frontmost else { return }
        notified[.turn(id)] = id
        notifier.post(Notice(sessionID: id, key: .turn(id), title: session.label, body: "Turn ended"))
    }

    // withdrawNotices withdraws each notice that matches ended.
    private func withdrawNotices(where ended: (_ key: NoticeKey, _ session: String) -> Bool) {
        for (key, session) in notified where ended(key, session) {
            notified.removeValue(forKey: key)
            notifier?.withdraw(key)
        }
    }

    // isUnread is whether the session's list row shows it unread: its latest
    // turn is unread and no request in flight marks that turn read.
    public func isUnread(_ id: String) -> Bool {
        guard let position = session(id)?.unread else { return false }
        return !marking.contains(MarkRead(session: id, through: position))
    }

    // markSeen marks the selected session read, through its listed unread
    // position, when the user sees it: its transcript is live and the app is
    // in front. The transcript then shows the turn at that position, since the
    // turn's updates precede its unread event and a session/get reply includes
    // every update before it.
    private func markSeen() {
        guard frontmost, case .live(let id, _) = transcript, selectedSession == id, let position = session(id)?.unread
        else { return }
        let mark = MarkRead(session: id, through: position)
        guard !marking.contains(mark) else { return }
        if ask(.sessionMarkRead(id, through: position), for: .markRead(mark)) { marking.insert(mark) }
    }

    // settleMarkRead ends the mark. The unread position moves by its own
    // event. A refusal or the lost connection leaves the session unread until
    // the next listing or event decides again.
    private func settleMarkRead(_ mark: MarkRead, _ outcome: Outcome) {
        marking.remove(mark)
        if case .reply(.failure(let message)) = outcome {
            logger.error("session/mark_read \(mark.session, privacy: .public): \(message, privacy: .public)")
        }
    }

    // applyToChat notifies of a new approval, and ends an ended approval's
    // draft, answer, and notice.
    private func applyToChat(_ id: String, _ update: Update) {
        switch update {
        case .approval(let approval):
            notify(id, approval)
        case .approvalEnded(let approvalID):
            chats[id]?.drafts.removeValue(forKey: approvalID)
            chats[id]?.answering.removeValue(forKey: approvalID)
            if notified.removeValue(forKey: .approval(approvalID)) != nil { notifier?.withdraw(.approval(approvalID)) }
        default:
            break
        }
    }

    // settleListing replaces the listing whole. An approval that ended while
    // the link was down sent no update: its session is gone or no longer
    // requires action. A turn notice goes once its session is read on any
    // device. A draft whose workspace is gone ends.
    private func settleListing(_ outcome: Outcome) {
        switch outcome {
        case .reply(.listing(let new)):
            listing = new
            withdrawNotices { key, session in
                switch key {
                case .approval: new.sessions[session]?.state != .requiresAction
                case .turn: new.sessions[session]?.unread == nil
                }
            }
            for draft in newSessions where new.order[draft.form.workspaceID] == nil {
                dropNewSession(draft.id)
            }
            dismissRenamingIfGone()
            markSeen()
        case .reply(.failure(let message)): logger.error("workspace/list: \(message, privacy: .public)")
        default: break
        }
    }

    private func settleCatalog(_ outcome: Outcome) {
        switch outcome {
        case .reply(.catalog(let new)):
            catalog = new
            // A slash token typed before the catalog arrived asked nothing.
            if let id = selection?.id { askSkills(id) }
        case .reply(.failure(let message)): logger.error("harness/list: \(message, privacy: .public)")
        default: break
        }
    }

    private func applyEvent(_ event: Event) {
        guard listing != nil else { return }
        switch event {
        case .workspaceCreated(let workspace):
            listing!.workspaces.append(workspace)
            listing!.order[workspace.id] = []
        case .workspaceRemoved(let id):
            for draft in newSessions where draft.form.workspaceID == id { dropNewSession(draft.id) }
            listing!.workspaces.removeAll { $0.id == id }
            for session in listing!.order.removeValue(forKey: id) ?? [] {
                listing!.sessions.removeValue(forKey: session)
            }
            dismissRenamingIfGone()
        case .workspaceRenamed(let id, let name):
            if let index = listing!.workspaces.firstIndex(where: { $0.id == id }) { listing!.workspaces[index].name = name }
        case .sessionCreated(let session):
            guard listing!.order[session.workspaceID] != nil else { return }
            listing!.sessions[session.id] = session
            listing!.order[session.workspaceID]!.append(session.id)
        case .sessionLabeled(let id, let label):
            listing!.sessions[id]?.label = label
        case .sessionConfigured(let id, let settings, let pending, let error):
            listing!.sessions[id]?.pending = pending
            if case .live(id, let live) = transcript { live.configure(settings) }
            if let error { chats[id, default: Chat()].error = error }
        case .sessionDestroyed(let id):
            chats.removeValue(forKey: id)
            texts.removeValue(forKey: id)
            // A destroyed session's approvals end with no update.
            withdrawNotices { $1 == id }
            if let session = listing!.sessions.removeValue(forKey: id) {
                listing!.order[session.workspaceID]?.removeAll { $0 == id }
            }
            dismissRenamingIfGone()
            if selectedSession == id { select(nil) }
        case .sessionArchived(let id, let archived):
            listing!.sessions[id]?.archived = archived
        case .sessionPinned(let id, let pinned):
            listing!.sessions[id]?.pinned = pinned
        case .sessionPaused(let id, let paused):
            listing!.sessions[id]?.paused = paused
        case .sessionFollowUps(let id, let rows, let error):
            // Only the shown session's queue, and its failed handoff, show.
            guard case .live(id, let live) = transcript else { return }
            live.setFollowUps(rows)
            reconcileFollowUpWork(id, rows)
            if let error { failure = "Follow-up Not Delivered: \(error)" }
        case .sessionUnread(let id, let position):
            guard listing!.sessions[id] != nil else { return }
            listing!.sessions[id]!.unread = position
            notifyTurn(id)
            markSeen()
        case .sessionRead(let id):
            listing!.sessions[id]?.unread = nil
            withdrawNotices { key, _ in key == .turn(id) }
        }
    }
}
