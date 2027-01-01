import Foundation
import ImageIO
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

// Loaded is a reply the app shows: its value, or why oxd refused it.
public enum Loaded<Value: Sendable & Equatable>: Sendable, Equatable {
    case value(Value)
    case failed(String)
}

// Pending is what a request in flight settles. Its reply, or the lost
// connection, goes to the settle method of the workflow named here.
private enum Pending: Equatable {
    case harnesses
    case ticked
    // choice is the models chosen for a purpose, as the settings show them,
    // and choosing is their change.
    case choice(Purpose)
    case choosing(Purpose)
    // models is what a harness offers, by its ID.
    case models(String)
    case skills
    case pairing
    case searchKey
    case mcpServers
    // passages is the search for a text.
    case passages(String)
    // matches is the find of a text in a session, with its newest entry then.
    case matches(String, text: String, newest: Int?)
    // chat is the session's send, configuration, or Stop.
    case chat(String)
    // followUp is the session's follow-up edit or removal.
    case followUp(String)
    // aside is a request apart from its session's chat, so it never holds up
    // a send or Stop, by what the alert says it can't do.
    case aside(String)
    case answer(String, approval: String)
    case markRead(MarkRead)
    // creation is a new-session draft's session, by the draft's ID.
    case creation(String)
    case action(ListAction)
    // adding is a new workspace, for the draft that asked for it, or else for
    // a new one if the selection is still what it was.
    case adding(draft: String?, from: Selection?)
    case image(String)
}

// Outcome is how a request ended: by oxd's reply, or unanswered when the
// connection was lost.
private enum Outcome {
    case reply(Response)
    case lost
}

// Watch is the stream of every session. Until the snapshot it begins with has
// ended, arriving holds what came of it.
private struct Watch {
    let id: RequestID
    var arriving: (listing: Listing, usage: [Usage])? = (Listing(), [])
}

// Opening is the read of a part of the selected session's conversation:
// arriving is what came of it, nil once it has all come.
private struct Opening {
    let id: RequestID
    var arriving: Conversation? = Conversation()
}

// pageEntries is how many entries of a conversation the app reads at once.
private let pageEntries = 100

private let lostConnection = "The connection to oxd closed."
// lostStopAndSend is a Stop and send the lost connection cut off, which may
// have stopped the turn and sent the prompt.
private let lostStopAndSend = "Connection lost. Check the transcript after reconnecting before sending again."
// followUpGone is why the follow-up editor closed: oxd no longer holds the
// follow-up.
private let followUpGone = "That prompt is no longer queued. Your changes are in the composer."

// NoticeKey is what a notification stands for, by its session: calls waiting
// for approval, or its latest unread turn. A later turn's notice replaces the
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

    var session: String {
        switch self {
        case .approval(let id), .turn(let id): id
        }
    }
}

// Notice is a notification: a session waits on an approval, or has an unread
// turn.
public struct Notice: Sendable, Equatable {
    public let key: NoticeKey
    public let title: String
    public let body: String
    public var sessionID: String { key.session }
}

// MarkRead is a mark on its way to oxd: the session, and the ID of what the
// user has seen of it.
public struct MarkRead: Sendable, Hashable {
    public let session: String
    public let unread: String
}

// ListAction is a sidebar request in flight, by its session.
public enum ListAction: Sendable, Hashable {
    case archive(String)
    case unarchive(String)

    var session: String {
        switch self {
        case .archive(let id), .unarchive(let id): id
        }
    }
}

// Renaming is the prompt that renames a workspace or session, and the text
// typed in it.
public struct Renaming: Sendable, Equatable {
    public enum Target: Sendable, Equatable {
        // folder is the name an empty text falls back to.
        case workspace(String, folder: String)
        case session(String)
    }

    public let target: Target
    public fileprivate(set) var text: String
}

// Deletion is the question whether to delete a session and its children, by
// their number.
public struct Deletion: Sendable, Equatable {
    let session: String
    public let title: String
    public let children: Int
}

// PromptEditing is the text view the prompt of a session or draft is typed in,
// which tells the store of each change. It shows the store's changes only when
// SwiftUI next updates it, and until then a key adds to what it showed before.
@MainActor
public protocol PromptEditing: AnyObject {
    // chat is the ID of the session or draft.
    var chat: String { get }
    // commit ends the composition of a character, such as an accented letter,
    // and tells the store of the text with it.
    func commit()
    // clear empties the text view at once.
    func clear()
}

// Notifier shows a Notice outside the app, and takes it back.
@MainActor
public protocol Notifier {
    func post(_ notice: Notice)
    func withdraw(_ key: NoticeKey)
}

// Store owns everything the app shows, and applies oxd's lines in the order
// oxd sent them, on the main actor.
//
// requests records what each request in flight settles. Its reply, or the
// lost connection, goes to that workflow's settle method, which applies
// either to the workflow's state. A request whose state the store discards
// and may ask for again is forgotten, so its late reply changes nothing. The
// streams, watch, repositoryWatch and opening, are apart: every line of one
// carries its ID. So are fetches, whose callers wait for the reply.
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
    // harnesses are what oxd runs agents with, the first the default.
    public private(set) var harnesses: [HarnessInfo] = []
    // offers is what each harness asked for it offers, by the harness's ID.
    private var offers: [String: Offered] = [:]
    // ticked are the models the user chose to pick from, none for all.
    private var ticked: [HarnessModel] = []
    private var usage: [Usage] = []
    // repositories stay as last told while the link is down.
    private var repositories = Repositories()
    // chosenModels are the models chosen for each purpose, as of when the
    // settings opened, with the user's changes since.
    public private(set) var chosenModels: [Purpose: ChosenModels] = [:]
    // skills are the skills as of the list asked for when a draft last became
    // a slash token, and nil until it arrives.
    public private(set) var skills: Loaded<[Skill]>?
    // pairing is how devices pair with oxd, as of its last reply.
    public private(set) var pairing: Loaded<DevicePairing>?
    // searchKey is the key agents search the web with, as the settings show it.
    public private(set) var searchKey = SearchKey()
    // mcpServers are the servers whose tools agents get, as the settings show them.
    public private(set) var mcpServers = McpServers()
    // section is the part of the session list the sidebar shows.
    public var section: SidebarSection = .workspaces
    // search is the user's search of the sessions, which shows in place of the
    // list.
    public private(set) var search: Search?
    // found is the entry of the selected session that the search led to.
    public private(set) var found: Found?
    // find is what the user finds in the selected session's conversation, while
    // the bar for it shows.
    public private(set) var find: Find?
    // lastFind is what the user found last, which the bar has as it opens again.
    @ObservationIgnored private var lastFind = ""
    // sidebarTop is the ID of the row at the top of the iPhone's sidebar, where
    // it starts when it shows again after another computer's.
    @ObservationIgnored public var sidebarTop: (any Hashable)?
    // collapsed are the workspaces the user closed in the sidebar, which
    // collapsedFile keeps across launches.
    public private(set) var collapsed: Set<SidebarGroup> = []
    // chats is each session's chat, from the user's first action on it.
    public private(set) var chats: [String: Chat] = [:]
    // texts is each session's unsent text, apart from its chat, so a
    // keystroke redraws only the views that read the text.
    private var texts: [String: String] = [:]
    // frontmost is whether the app shows the selection to the user, which the
    // app reports: on Mac, whether the main window is the key window; on
    // iPhone, whether the scene is active. An approval for the session the
    // user is looking at posts no notice, and a turn's notice posts only while
    // this is false. A session the user sees is marked read. The user looks at a
    // session only while its chat shows.
    public var frontmost = false {
        didSet {
            guard frontmost != oldValue else { return }
            // The user may tick models on another device, and oxd doesn't tell.
            if frontmost { askTicked() }
            viewedChanged()
        }
    }
    // chatCovered is whether a page covers the selected session's chat, which
    // the app reports on iPhone. On the Mac, nothing does.
    public var chatCovered = false {
        didSet { if chatCovered != oldValue { viewedChanged() } }
    }
    // browsing is what is open of each session's files, from the first the
    // user opens.
    private var browsing: [String: Browsing] = [:]
    // files are the files that agents named, by the directory each agent was
    // in and then the path it wrote.
    public private(set) var files: [String: [String: String]] = [:]
    // finding are the paths to ask oxd for next, by directory.
    @ObservationIgnored private var finding: [String: Set<String>] = [:]
    // newSessions are the new-session drafts, oldest first.
    public private(set) var newSessions: [NewSession] = []
    // draftLabels are the sidebar titles of the drafts it lists: those whose
    // prompt holds more than whitespace or an image, or is being created.
    // Kept apart from texts, a keystroke redraws the sidebar only when a
    // draft's title changes.
    public private(set) var draftLabels: [String: String] = [:]
    // actions are the sidebar requests in flight. Like marking, it is observed
    // apart from requests, so a request coming and going redraws only the
    // views that show it.
    public private(set) var actions: Set<ListAction> = []
    // marking are the marks on their way. A session shows read meanwhile.
    public private(set) var marking: Set<MarkRead> = []
    // failure is the alert's message: why oxd refused an action.
    public private(set) var failure: String?
    // removing is the workspace whose removal waits for the user to confirm.
    public private(set) var removing: Workspace?
    // deleting is the session whose deletion waits for the user to confirm.
    public private(set) var deleting: Deletion?
    // renaming is the Rename prompt, while it shows.
    public private(set) var renaming: Renaming?
    // images are the selected session's stored images the transcript has
    // shown, by image ID, loaded on demand. Each is observed on its own.
    @ObservationIgnored private var images: [String: StoredImage] = [:]
    // shownImage is the file the stored image open at full size is written
    // to, in a temporary folder of its own, for Quick Look to show.
    public private(set) var shownImage: URL?

    // requests are the requests in flight on the connection, by what each
    // settles.
    @ObservationIgnored private var requests: [RequestID: Pending] = [:]
    @ObservationIgnored private var fetches: [RequestID: CheckedContinuation<Response?, Never>] = [:]
    // savesMcpServer is whether the change of the MCP servers under way saves
    // one, whose form shows why if oxd refuses.
    @ObservationIgnored private var savesMcpServer = false
    @ObservationIgnored private var watch: Watch?
    @ObservationIgnored private var repositoryWatch: RequestID?
    // opening is the selected session's conversation, and earlier the page
    // before it on its way.
    @ObservationIgnored private var opening: Opening?
    @ObservationIgnored private var earlier: Opening?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private let dial: @MainActor () async throws -> Connection
    // reader dials and then applies the connection's lines; nil while no
    // dial or connection is in progress.
    @ObservationIgnored private var reader: Task<Void, Never>?
    // pace is how long reader waits after each apply before taking the
    // lines read meanwhile, so a burst costs at most one view update per pace.
    // It doesn't wait while a part of a conversation loads, which shows only
    // once all of it is here.
    private static let pace: Duration = .milliseconds(50)
    @ObservationIgnored private let retryDelay: Duration
    @ObservationIgnored private let notifier: (any Notifier)?
    // editor is the text view of the composer that shows.
    @ObservationIgnored public weak var editor: (any PromptEditing)?
    // notified holds each notice posted and not yet withdrawn.
    @ObservationIgnored private var notified: Set<NoticeKey> = []
    @ObservationIgnored private let collapsedFile: CollapsedFile
    // draftFolder keeps what is unsent across launches, and saved is what it
    // holds.
    @ObservationIgnored private let draftFolder: DraftFolder
    @ObservationIgnored private var saved: [SavedDraft] = []

    // init starts with what is unsent in folder, where the app keeps what it
    // holds for the oxd it dials.
    public init(
        dial: @escaping @MainActor () async throws -> Connection, retryDelay: Duration,
        notifier: (any Notifier)? = nil, folder: URL
    ) {
        self.dial = dial
        self.retryDelay = retryDelay
        self.notifier = notifier
        collapsedFile = CollapsedFile(url: folder.appending(path: "collapsed.json"))
        collapsed = collapsedFile.load()
        draftFolder = DraftFolder(url: folder.appending(path: "drafts"))
        saved = draftFolder.load()
        for draft in saved {
            var chat = Chat()
            chat.images = draft.images
            guard chat.sendable(draft.text) else { continue }
            texts[draft.id] = draft.text
            chats[draft.id] = chat
            guard let form = draft.form else { continue }
            newSessions.append(NewSession(id: draft.id, form: form))
            relabel(draft.id)
        }
    }

#if os(macOS)
    public convenience init(socket: String, retryDelay: Duration, notifier: any Notifier, folder: URL) {
        self.init(
            dial: { try await OxKit.dial(path: socket) }, retryDelay: retryDelay, notifier: notifier, folder: folder)
    }
#endif

    public convenience init(pairing: Pairing, retryDelay: Duration, folder: URL) {
        self.init(dial: { try await OxKit.dial(pairing) }, retryDelay: retryDelay, folder: folder)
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
                    if self?.isLoadingConversation != true { try await Task.sleep(for: Store.pace) }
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
    // the computer does not pair with the device, which no later dial changes.
    // Then the listing goes too, so the error shows in its place.
    private func failedToConnect(_ error: any Error) {
        reader = nil
        #if os(macOS)
        switch error {
        case DialError.notListening:
            // An oxd that is not listening yet is no failure, so the link
            // stays down without an error.
            link = .down(error: nil)
        default:
            link = .down(error: "\(error)")
        }
        #else
        link = .down(error: "\(error)")
        #endif
        if error is Unpaired {
            listing = nil
            return
        }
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
        ask(.listHarnesses, for: .harnesses)
        askTicked()
        watch = Watch(id: connection.send(.watchSessions))
        repositoryWatch = connection.send(.watchRepositories)
        search?.answer = nil
        askPassages()
        find?.expire()
        for (id, image) in images where image.load == .loading { ask(.readImage(id), for: .image(id)) }
        if let selectedSession { open(selectedSession, previous: transcript.shown?.transcript) }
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
    private func settle(_ id: RequestID, _ reply: Response) {
        if let fetch = fetches.removeValue(forKey: id) { return fetch.resume(returning: reply) }
        guard let pending = requests.removeValue(forKey: id) else { return }
        settle(pending, .reply(reply))
    }

    private func settle(_ pending: Pending, _ outcome: Outcome) {
        switch pending {
        case .harnesses: settleHarnesses(outcome)
        case .ticked: settleTicked(outcome)
        case .choice(let purpose): settleChoice(purpose, outcome)
        case .choosing(let purpose): settleChoosing(purpose, outcome)
        case .models(let harness): settleModels(harness, outcome)
        case .skills: settleSkills(outcome)
        case .pairing: settlePairing(outcome)
        case .searchKey: settleSearchKey(outcome)
        case .mcpServers: settleMcpServers(outcome)
        case .passages(let text): settlePassages(text, outcome)
        case .matches(let id, let text, let newest): settleMatches(id, text, newest, outcome)
        case .chat(let id): settleChat(id, outcome)
        case .followUp(let id): settleFollowUp(id, outcome)
        case .aside(let title): settleAside(title, outcome)
        case .answer(let id, let approval): settleAnswer(id, approval, outcome)
        case .markRead(let mark): settleMarkRead(mark, outcome)
        case .creation(let id): settleCreation(id, outcome)
        case .action(let action): settleAction(action, outcome)
        case .adding(let draft, let from): settleAdding(draft, from, outcome)
        case .image(let id): settleImage(id, outcome)
        }
    }

    // failRequests settles every request in flight as lost, since the
    // connection that would answer them is gone. Accepted answers end too:
    // the conversation, read again, shows the approvals still waiting.
    private func failRequests() {
        watch = nil
        repositoryWatch = nil
        opening = nil
        earlier = nil
        let unanswered = fetches.values
        fetches = [:]
        for fetch in unanswered { fetch.resume(returning: nil) }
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

    // select selects a session, or none, and loads its transcript.
    public func select(_ id: String?) {
        select(item: id.map(Selection.session))
    }

    // select(item:) selects a session or draft, or none. The previous
    // session's transcript and images are dropped, with their requests. A
    // draft left with nothing in it ends, with any image it is loading.
    private func select(item: Selection?) {
        guard item != selection else { return }
        let left = selection
        selection = item
        selectionGroup = nil
        images = [:]
        dismissImage()
        forget { if case .image = $0 { true } else { false } }
        if case .newSession(let id) = left, draftLabels[id] == nil {
            dropNewSession(id)
        }
        opening = nil
        earlier = nil
        found = nil
        find = nil
        transcript = .none
        if let selectedSession {
            open(selectedSession)
            askEfforts(selectedSession)
        }
        askOffers()
        if let id = item?.chat { askSkills(id) }
        withdrawNotices()
    }

    // open reads the selected session's conversation, showing previous until
    // it loads. While the link is down, the next connection reads it.
    private func open(_ id: String, previous: LiveTranscript? = nil) {
        transcript = .loading(id, previous: previous)
        guard let connection else { return }
        earlier = nil
        opening = Opening(id: connection.send(.openConversation(session: id, .newest(pageEntries))))
    }

    // readEarlier reads the page before the shown transcript, unless that is
    // all of it or a page is on its way.
    public func readEarlier() { readEarlier(pageEntries) }

    private func readEarlier(_ count: Int) {
        guard case .live(let id, let live) = transcript, live.hasEarlier, earlier == nil, let connection else { return }
        let span = Span.earlier(before: live.first, count: count)
        earlier = Opening(id: connection.send(.openConversation(session: id, span)))
    }

    // reachFound reads back to the entry a find or a search led to, and some
    // before it.
    private func reachFound() {
        guard let position = find?.current?.position ?? found?.position,
            case .live(_, let live) = transcript, live.first > position
        else { return }
        readEarlier(live.first - position + pageEntries)
    }

    // isLoadingConversation is whether the selected session's conversation or
    // an earlier page of it is on its way.
    private var isLoadingConversation: Bool {
        if case .loading = transcript { true } else { earlier != nil }
    }

    // converse applies a line of the selected session's conversation.
    private func converse(_ response: Response) {
        guard case .loading(let id, let previous) = transcript, opening?.arriving != nil else { return }
        switch response {
        case .snapshotEnd:
            let conversation = opening!.arriving!
            opening!.arriving = nil
            // The transcript shown keeps its rows, so the reader keeps their
            // place across a reconnect.
            let live = previous ?? LiveTranscript()
            live.load(conversation)
            transcript = .live(id, live)
            reconcile(id, live)
            markSeen()
            askMatches()
            reachFound()
        case .failure(let message): transcript = .failed(id, message)
        default: opening!.arriving!.add(response)
        }
    }

    // recall applies a line of the page before the shown transcript.
    private func recall(_ response: Response) {
        switch response {
        case .snapshotEnd:
            if case .live(_, let live) = transcript { live.prepend(earlier!.arriving!) }
            earlier = nil
            reachFound()
        case .failure(let message):
            logger.error("read earlier entries: \(message, privacy: .public)")
            earlier = nil
        default: earlier!.arriving!.add(response)
        }
    }

    // reconcile ends the user's work on approvals and follow-ups that the
    // session no longer has.
    private func reconcile(_ id: String, _ live: LiveTranscript) {
        guard var chat = chats[id] else { return }
        let held = Set(live.approvals.map(\.id))
        chat.drafts = chat.drafts.filter { held.contains($0.key) }
        chat.answering = chat.answering.filter { held.contains($0.key) }
        if chat != chats[id] { chats[id] = chat }
        reconcileFollowUpWork(id)
    }

    // searchFor searches the sessions for text, which can be empty.
    public func searchFor(_ text: String) {
        search = Search(text: text, answer: search?.answer)
        askPassages()
    }

    public func endSearch() {
        search = nil
        found = nil
    }

    // askPassages has oxd search for the latest text, one search at a time.
    private func askPassages() {
        guard let search, !search.query.isEmpty, !search.isAnswered else { return }
        let asked = requests.values.contains { if case .passages = $0 { true } else { false } }
        if !asked { ask(.search(search.query), for: .passages(search.query)) }
    }

    private func settlePassages(_ text: String, _ outcome: Outcome) {
        switch outcome {
        case .reply(.passages(let passages)): search?.answer = (text, .value(passages))
        case .reply(.failure(let message)): search?.answer = (text, .failed(message))
        default: return
        }
        if search?.entered == true {
            search?.entered = false
            openFirst()
        }
        askPassages()
    }

    // canFind is whether the user can find text that way in what they last used,
    // the chat or a file.
    public func canFind(_ action: FileFind.Action) -> Bool {
        if let file = panes.fileInUse { return !isImage(file) }
        guard transcript.shown != nil else { return false }
        return switch action {
        case .start, .next, .previous: true
        case .useSelection, .jumpToSelection: false
        }
    }

    // find(action) finds in what the user last used. In the chat, next is older.
    public func find(_ action: FileFind.Action) {
        guard canFind(action) else { return }
        if let file = panes.fileInUse { return arrange { $0.find(action, in: file) } }
        switch action {
        case .next where find != nil: stepFind(1)
        case .previous where find != nil: stepFind(-1)
        default: startFind()
        }
    }

    // startFind shows the bar that finds text in the conversation.
    public func startFind() {
        guard find == nil else {
            find!.asked += 1
            return
        }
        find = Find(text: lastFind)
        askMatches()
    }

    public func findFor(_ text: String) {
        guard find != nil else { return }
        lastFind = text
        find!.text = text
        askMatches()
    }

    // stepFind goes to the match that many older than the current one.
    public func stepFind(_ offset: Int) {
        find?.step(offset)
        reachFound()
    }

    public func endFind() { find = nil }

    // askMatches has oxd find the latest text, one find at a time, and again as
    // the conversation gets entries.
    private func askMatches() {
        guard let find, case .live(let id, let live) = transcript, !find.isAnswered(at: live.last) else { return }
        if isWhitespace(find.text) { return self.find!.settle(Find.Answer(text: find.text, newest: live.last)) }
        let asked = requests.values.contains { if case .matches = $0 { true } else { false } }
        if !asked {
            ask(.find(session: id, text: find.text), for: .matches(id, text: find.text, newest: live.last))
        }
    }

    private func settleMatches(_ id: String, _ text: String, _ newest: Int?, _ outcome: Outcome) {
        if id == selectedSession, find != nil {
            switch outcome {
            case .reply(.found(let hits)): find!.settle(Find.Answer(text: text, hits: hits, newest: newest))
            case .reply(.failure(let message)):
                find!.settle(Find.Answer(text: text, newest: newest, error: message))
            default: return
            }
            reachFound()
        }
        askMatches()
    }

    // searchResults are what the search finds.
    public var searchResults: SearchResults {
        search.map { OxKit.searchResults($0, in: sessionGroups, labels: draftLabels) } ?? SearchResults()
    }

    // openResult is the search result the user opened last, while it shows.
    public var openResult: SearchResult.ID? {
        selection.map { SearchResult.ID(item: $0, position: found?.position) }
    }

    // openFirst opens the first result. Until oxd answers for what the user
    // typed, which conversation is first isn't known, so it opens then.
    public func openFirst() {
        let results = searchResults
        if let title = results.titles.first {
            open(result: title.id)
        } else if search?.isAnswered == false {
            search?.entered = true
        } else if let conversation = results.conversations.first {
            open(result: conversation.id)
        }
    }

    // open(result) shows a search result: a passage where it was said, and a
    // session found for its title, or a draft, as the list does. None leaves
    // the session, as on iPhone.
    public func open(result: SearchResult.ID?) {
        select(item: result?.item)
        found = result?.position.map { Found(position: $0, words: search?.words ?? []) }
        reachFound()
    }

    // select(row) selects what a sidebar row stands for, and that row.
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
        collapsedFile.save(collapsed)
    }

    // sessionGroups is every workspace and what is in it.
    public var sessionGroups: SessionGroups {
        guard let listing else { return .empty }
        return OxKit.sessionGroups(listing, drafts: newSessions.filter { draftLabels[$0.id] != nil })
    }

    // shownGroups is what the sidebar shows of them.
    public var shownGroups: [ShownGroup] {
        OxKit.shownGroups(sessionGroups, in: section)
    }

    // shownOrder is the rows the sidebar shows, from top to bottom.
    private var shownOrder: [SidebarRow] {
        sidebarOrder(shownGroups, collapsed: collapsed)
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

    // askSkills asks oxd for the skills where the session or draft works, when
    // its draft is a slash token. Until the reply, the menu offers none, since
    // one listed before may have been deleted.
    private func askSkills(_ id: String) {
        guard slashToken(draft(id)) != nil,
            let directory = newSession(id)?.form.workspaceID ?? session(id)?.directory
        else { return }
        skills = nil
        forget { $0 == .skills }
        ask(.listSkills(directory: directory), for: .skills)
    }

    private func settleSkills(_ outcome: Outcome) {
        switch outcome {
        case .reply(.skills(let new)): skills = .value(new)
        case .reply(.failure(let message)): skills = .failed(message)
        default: break
        }
    }

    // loadPairing asks oxd for its pairing code when the link is up and no
    // request is pending.
    public func loadPairing() {
        if !asking(.pairing) { ask(.readPairing, for: .pairing) }
    }

    // unpairDevices has oxd replace its pairing, which disconnects every
    // device until it scans the new code, when the link is up and no request
    // is pending.
    public func unpairDevices() {
        if !asking(.pairing) { ask(.unpairDevices, for: .pairing) }
    }

    private func settlePairing(_ outcome: Outcome) {
        switch outcome {
        case .reply(.pairing(let new)): pairing = .value(new)
        case .reply(.failure(let message)): pairing = .failed(message)
        default: break
        }
    }

    // loadSearchKey asks oxd whether it has a key to search the web with, when
    // the link is up and no request is pending.
    public func loadSearchKey() {
        if !asking(.searchKey) { ask(.readSearchKey, for: .searchKey) }
    }

    // saveSearchKey has oxd check key and then keep it in place of any before.
    public func saveSearchKey(_ key: String) { changeSearchKey(.saveSearchKey(key)) }

    public func removeSearchKey() { changeSearchKey(.removeSearchKey) }

    private func changeSearchKey(_ request: Request) {
        guard !asking(.searchKey), ask(request, for: .searchKey) else { return }
        searchKey.saving = true
        searchKey.error = nil
    }

    private func settleSearchKey(_ outcome: Outcome) {
        switch outcome {
        case .reply(.searchKey(let saved)): searchKey = SearchKey(saved: saved)
        case .reply(.failure(let message)): searchKey.error = message
        case .lost: if searchKey.saving { searchKey.error = lostConnection }
        default: break
        }
        searchKey.saving = false
    }

    // loadMcpServers asks oxd for the user's MCP servers, when the link is up
    // and no request is pending.
    public func loadMcpServers() {
        if !asking(.mcpServers) { ask(.readMcpServers, for: .mcpServers) }
    }

    // saveMcpServer has oxd check server and then keep it, in place of the one
    // called replaced if given.
    public func saveMcpServer(_ server: McpServerDraft, replacing replaced: String?) {
        savesMcpServer = changeMcpServers(.saveMcpServer(server, replacing: replaced))
    }

    public func switchMcpServer(_ name: String, on: Bool) { changeMcpServers(.switchMcpServer(name, on: on)) }

    public func removeMcpServer(_ name: String) { changeMcpServers(.removeMcpServer(name)) }

    @discardableResult
    private func changeMcpServers(_ request: Request) -> Bool {
        guard !asking(.mcpServers), ask(request, for: .mcpServers) else { return false }
        mcpServers = McpServers(saved: mcpServers.saved, changing: true)
        return true
    }

    private func settleMcpServers(_ outcome: Outcome) {
        let (saves, changing) = (savesMcpServer, mcpServers.changing)
        savesMcpServer = false
        mcpServers.changing = false
        let problem: String
        switch outcome {
        case .reply(.mcpServers(let servers)):
            mcpServers = McpServers(saved: servers)
            return
        case .reply(.failure(let message)): problem = message
        case .lost where changing: problem = lostConnection
        default: return
        }
        if saves { mcpServers.refusal = problem } else { mcpServers.error = problem }
    }

    // offeredSkills are the skills the session's draft completes to.
    public func offeredSkills(_ id: String) -> [Skill] {
        guard case .value(let skills) = skills else { return [] }
        return matchingSkills(draft: draft(id), skills: skills)
    }

    // skillsFailure is why the session's draft, a slash token, completes to
    // no skill: oxd couldn't list them.
    public func skillsFailure(_ id: String) -> String? {
        guard slashToken(draft(id)) != nil, case .failed(let message) = skills else { return nil }
        return message
    }

    // chooseSkill replaces the session's draft with the skill's command.
    public func chooseSkill(_ id: String, _ skill: Skill) {
        setDraft(id, skill.command)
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
    // open, or shows why they were refused. saveFollowUp checks their size
    // together with the images the follow-up keeps, which may be loading.
    private func attachToFollowUp(_ id: String, _ edit: UUID, _ data: Result<[Data], AttachError>) {
        var refused: AttachError?
        let open = chats[id]!.addToFollowUp(edit) { draft in
            switch data.flatMap({ OxKit.attach($0, to: draft.added) }) {
            case .success(let images): draft.added = images
            case .failure(let error): refused = error
            }
        }
        if open, let refused { chats[id]!.error = refused.message }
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

    // free is the session when the link is up, its transcript is live, it is
    // not archived, and no request of the session's is in flight.
    private func free(_ id: String) -> Session? {
        guard connection != nil, case .live(id, _) = transcript, let session = session(id), !session.archived,
            chat(id).request == nil
        else { return nil }
        return session
    }

    // canSubmit is whether the draft can go as submit: nothing is in flight,
    // the draft holds text or images with none loading, and no follow-up
    // editor is open. Queuing and Stop and send also need a turn under way. A
    // new-session draft only sends, by creating its session.
    public func canSubmit(_ id: String, _ submit: Submit) -> Bool {
        if newSession(id) != nil { return submit == .send && canCreate(id) }
        guard free(id) != nil else { return false }
        let chat = chat(id)
        guard chat.sendable(draft(id)), !chat.isLoadingImages, chat.followUpWork?.editor == nil else { return false }
        return submit == .send || canSteer(id)
    }

    // canSteer is whether a prompt sent now steers the session's turn.
    public func canSteer(_ id: String) -> Bool { session(id)?.work != nil }

    // canStop is whether the session has a turn to stop and nothing is in
    // flight.
    public func canStop(_ id: String) -> Bool { free(id)?.work != nil }

    // isWorking is whether the session runs a turn or waits on an approval.
    public func isWorking(_ id: String) -> Bool { session(id)?.isWorking == true }

    // canConfigure is whether a setting can change: oxd takes a change in any
    // state, one request at a time.
    public func canConfigure(_ id: String) -> Bool { free(id) != nil }

    // settingMenus are the session's model, effort, and approvals menus.
    public func settingMenus(_ id: String) -> [SettingMenu] {
        guard let session = session(id) else { return [] }
        return session.menus(
            offered: offers[session.harness]?.models ?? [], ticked: ticked, sending: chat(id).pending,
            enabled: canConfigure(id))
    }

    // picking is what the session or draft runs on, and what else it could.
    // A session keeps its harness. A change on its way doesn't disable it, so
    // the picker doesn't blink at each.
    public func picking(_ id: String) -> ModelPicking? {
        if let form = newSession(id)?.form {
            let groups = modelGroups
            let model = groups.first { $0.id == form.harness }?.models.first { $0.id == form.picks.model }
            return ModelPicking(
                harness: harness(form.harness), groups: groups, model: form.picks.model,
                efforts: model?.efforts ?? [], effort: form.picks.effort, enabled: !creating(id))
        }
        guard let session = session(id) else { return nil }
        let menus = settingMenus(id)
        let (model, effort) = (menus[0], menus[1])
        let harness = harness(session.harness)
        let models = model.choices.map { Model(id: $0.value, name: $0.name, efforts: []) }
        return ModelPicking(
            harness: harness, groups: [ModelGroup(harness: harness, models: models, note: nil)],
            model: model.current.isEmpty ? nil : model.current, efforts: effort.choices, effort: effort.current,
            enabled: model.enabled || chat(id).pending != nil)
    }

    private func harness(_ id: String) -> HarnessInfo {
        harnesses.first { $0.id == id } ?? HarnessInfo(id: id, name: id)
    }

    // pickModel puts the session or draft on one of its picking's models.
    public func pickModel(_ id: String, harness: String, model: String) {
        guard newSession(id) == nil else { return chooseModel(id, harness: harness, model: model) }
        if model != picking(id)?.model { configure(id, SettingChange(.model, model)) }
    }

    // pickEffort puts the session or draft on one of its picking's efforts.
    public func pickEffort(_ id: String, _ effort: String) {
        guard newSession(id) == nil else { return chooseEffort(id, effort) }
        if effort != picking(id)?.effort { configure(id, SettingChange(.effort, effort)) }
    }

    // approvals is the session's or draft's approval mode, as a menu.
    public func approvals(_ id: String) -> SettingMenu? {
        guard let form = newSession(id)?.form else { return settingMenus(id).last }
        return approvalsMenu(form.mode.rawValue, enabled: !creating(id))
    }

    // setApprovals puts the session or draft in one of the modes.
    public func setApprovals(_ id: String, _ mode: ApprovalMode) {
        guard var form = newSession(id)?.form else {
            return configure(id, SettingChange(.mode, mode.rawValue))
        }
        form.mode = mode
        editNewSession(id, form)
    }

    // limits are the limits of the subscription that pays for the session or
    // draft, once an agent on it has told.
    public func limits(_ id: String) -> [UsageLimit] {
        let on: (harness: String, model: String?)? =
            if let form = newSession(id)?.form { (form.harness, form.picks.model) }
            else { session(id).map { ($0.harness, $0.chosen("model")) } }
        guard let on else { return [] }
        return usage.first { $0.harness == on.harness && (on.model ?? "").hasPrefix($0.models) }?.limits ?? []
    }

    // contextUsed is the percentage of its context window that the session's
    // conversation takes up, once its agent has told, unless it is to change
    // models. A draft has none.
    public func contextUsed(_ id: String) -> Int? {
        guard let session = session(id), session.pending["model"] == nil else { return nil }
        return session.context
    }

    // error is what the composer says is wrong: with the last request, or with
    // a setting its agent refused.
    public func error(_ id: String) -> String? {
        if let error = chat(id).error { return error }
        return session(id)?.refused.map { "Can’t change settings: \($0)" }
    }

    // agentFailure is what is wrong with the session's agent, unless the
    // transcript already says so, of one that failed in a turn.
    public func agentFailure(_ id: String) -> String? {
        if case .live(id, let live) = transcript, live.failed { return nil }
        return session(id)?.failure
    }

    private func editor(_ id: String) -> (any PromptEditing)? {
        editor?.chat == id ? editor : nil
    }

    // take takes the prompt out of the composer, and out of its text view
    // before another key can add to it and make it the draft again.
    private func take(_ id: String) -> Outgoing {
        let prompt = chats[id, default: Chat()].take(&texts[id, default: ""])
        editor(id)?.clear()
        return prompt
    }

    // submit takes the draft out of the composer and sends it as submit
    // says. A new-session draft's send creates its session.
    public func submit(_ id: String, _ submit: Submit) {
        editor(id)?.commit()
        if newSession(id) != nil {
            if submit == .send { create(id) }
            return
        }
        guard canSubmit(id, submit) else { return }
        // oxd carries out a connection's requests in order. A turn that ends
        // before it can be stopped leaves the prompt to begin the next.
        if submit == .stopAndSend, let work = session(id)?.work {
            connection?.send(.interrupt(session: id, work: work))
        }
        let prompt = take(id)
        draftChanged(id)
        dispatch(
            id, .send(prompt, submit),
            .send(session: id, text: prompt.text, images: prompt.images.map(\.data), queued: submit == .queue))
    }

    // configure changes one setting of the session. A model the user ticked
    // without the effort the session is on comes with one they did, sent with
    // it so no prompt can come between them.
    public func configure(_ id: String, _ change: SettingChange) {
        guard canConfigure(id), let session = session(id) else { return }
        guard change.field != .mode else {
            guard let mode = ApprovalMode(rawValue: change.value) else { return }
            dispatch(id, .configure(change), .setMode(session: id, mode))
            return
        }
        dispatch(
            id, .configure(change), .configure(session: id, setting: change.field.rawValue, value: change.value))
        guard change.field == .model else { return }
        askModels(session.harness)
        let on = session.chosen("effort")
        let kept = ticked.first { $0.harness == session.harness && $0.id == change.value }?.efforts ?? []
        if let effort = kept.first(where: { $0.value == on }) ?? kept.first, effort.value != on {
            ask(.configure(session: id, setting: "effort", value: effort.value), for: .aside("Change Effort"))
        }
    }

    // interrupt asks the session to stop its turn.
    public func interrupt(_ id: String) {
        if canStop(id), let work = session(id)?.work {
            dispatch(id, .interrupt, .interrupt(session: id, work: work))
        }
    }

    // canStopProcess is whether the link is up and the process is neither
    // stopping nor finished.
    public func canStopProcess(_ id: String, _ process: ShellProcess) -> Bool {
        connection != nil && process.state != .stopping && !process.finished
    }

    // stopProcess asks oxd to stop one of the session's shell processes, which
    // oxd then shows as stopping.
    public func stopProcess(_ id: String, _ process: ShellProcess) {
        if canStopProcess(id, process) {
            ask(.stopProcess(session: id, process: process.id), for: .aside("Stop Process"))
        }
    }

    // canDeleteJobs is whether the link is up.
    public var canDeleteJobs: Bool { connection != nil }

    // deleteJob asks oxd to delete one of the session's scheduled jobs, which
    // stops any run of it.
    public func deleteJob(_ id: String, _ job: Job) {
        if canDeleteJobs { ask(.deleteJob(session: id, job: job.id), for: .aside("Delete Job")) }
    }

    // jobHold is why the shown session's jobs don't run, if they don't.
    public func jobHold(_ id: String) -> JobHold? {
        guard let session = session(id) else { return nil }
        if session.archived { return .archived }
        if session.paused { return .stopped }
        guard case .live(id, let live) = transcript else { return nil }
        return live.failed ? .stopped : nil
    }

    // settleAside raises the alert for a refusal. What the lost connection cut
    // off shows in the next list of sessions.
    private func settleAside(_ title: String, _ outcome: Outcome) {
        if case .reply(.failure(let message)) = outcome { failure = "Can’t \(title): \(message)" }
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
            if case .send(let prompt, _) = request {
                chats[id]!.restore(prompt, to: &texts[id, default: ""])
                draftChanged(id)
            }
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

    // awaiting is the calls whose approvals wait on the user.
    public func awaiting(_ id: String) -> Set<String> { Set(waiting(id).map(\.call)) }

    // showsWorking is whether the transcript says that the session works: it
    // runs, over the current connection, with no call unfinished.
    public func showsWorking(_ id: String) -> Bool {
        guard connection != nil, session(id)?.activity == .running, case .live(id, let live) = transcript
        else { return false }
        return !live.toolRunning
    }

    // draft is the approval's unsent answer, empty until the user changes it.
    public func draft(_ id: String, _ approval: Approval) -> ApprovalDraft {
        chats[id]?.drafts[approval.id] ?? ApprovalDraft()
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
    private func answer(_ id: String, _ approval: Approval, _ answer: Request) {
        ask(answer, for: .answer(id, approval: approval.id))
        chats[id, default: Chat()].answering[approval.id] = .sending
        chats[id]!.error = nil
    }

    // settleAnswer settles an answer oxd accepted or refused, or the lost
    // connection cut off. An answer whose approval ended meanwhile is gone
    // already.
    private func settleAnswer(_ id: String, _ approval: String, _ outcome: Outcome) {
        guard chats[id]?.answering[approval] == .sending else { return }
        switch outcome {
        case .reply(.accepted):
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

    // canAllow is whether the approval can be allowed: no reply is typed.
    public func canAllow(_ id: String, _ approval: Approval) -> Bool {
        canAnswer(id, approval) && !draft(id, approval).replied
    }

    public func allow(_ id: String, _ approval: Approval) {
        if canAllow(id, approval) { answer(id, approval, .allow(session: id, approval: approval.id)) }
    }

    // deny denies with the typed reply.
    public func deny(_ id: String, _ approval: Approval) {
        guard canAnswer(id, approval) else { return }
        answer(id, approval, .deny(session: id, approval: approval.id, reason: draft(id, approval).reason))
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
        return live.waiting.filter(\.queued).map(FollowUp.init)
    }

    // queueHeld is whether the follow-ups wait for a prompt, as the last turn
    // failed.
    public func queueHeld(_ id: String) -> Bool {
        guard case .live(id, let live) = transcript else { return false }
        return live.failed && !followUps(id).isEmpty
    }

    // followUpEditor is the session's open follow-up editor, while oxd still
    // holds its follow-up.
    public func followUpEditor(_ id: String) -> FollowUpEditor? {
        guard let work = chats[id]?.followUpWork, let draft = work.editor,
            let row = followUps(id).first(where: { $0.id == draft.id })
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
        guard canOpenFollowUp(id), followUps(id).contains(where: { $0.id == row.id }) else { return }
        chats[id, default: Chat()].followUpWork = .editing(FollowUpDraft(id: row.id))
        chats[id]!.error = nil
        // A save sends every image the follow-up keeps.
        for image in row.images { loadImage(image) }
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
    // follow-ups take edits, no image is loading, and there is a change.
    public func canSaveFollowUp(_ id: String) -> Bool {
        guard canEditFollowUps(id), !chat(id).isLoadingImages, let editor = followUpEditor(id), editor.editable
        else { return false }
        return editor.draft.changes(editor.row) && images(of: editor) != nil
    }

    // images are those the editor's follow-up will hold, nil until each it
    // keeps has loaded.
    private func images(of editor: FollowUpEditor) -> [Data]? {
        var kept: [Data] = []
        for id in editor.retained {
            guard case .loaded(let data, _)? = image(id).load else { return nil }
            kept.append(data)
        }
        return kept + editor.draft.added.map(\.data)
    }

    // saveFollowUp sends the editor's changes, keeping it open until oxd
    // replies. oxd hangs up on images that are too large together, so those
    // aren't sent.
    public func saveFollowUp(_ id: String) {
        editor(id)?.commit()
        guard canSaveFollowUp(id), let editor = followUpEditor(id), let images = images(of: editor) else { return }
        guard fits(images) else {
            chats[id]!.error = AttachError.tooLarge.message
            return
        }
        ask(.editPrompt(session: id, prompt: editor.row.id, text: editor.text, images: images), for: .followUp(id))
        chats[id]!.followUpWork = .saving(editor.draft)
        chats[id]!.error = nil
    }

    // removeFollowUp asks oxd to drop one of the session's follow-ups. An
    // open editor stays open meanwhile.
    public func removeFollowUp(_ id: String, _ row: FollowUp) {
        guard canEditFollowUps(id) else { return }
        let editing = chat(id).followUpWork?.editor
        guard ask(.removePrompt(session: id, prompt: row.id), for: .followUp(id)) else { return }
        chats[id, default: Chat()].followUpWork = .removing(row.id, editing: editing)
        chats[id]!.error = nil
    }

    // settleFollowUp settles a save or removal. A saved edit closes the
    // editor. A failed save reopens it, unless oxd no longer holds its
    // follow-up, whose changes return to the composer. A removal returns to
    // the editor it kept open. Either failure shows why.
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
            guard followUps(id).contains(where: { $0.id == draft.id }) else {
                chats[id]!.followUpWork = nil
                return recover(id, draft)
            }
            chats[id]!.followUpWork = .editing(draft)
            chats[id]!.error = error
        case .removing(_, let editing):
            chats[id]!.followUpWork = editing.map(FollowUpWork.editing)
            // A removal that succeeds leaves the error standing, which may
            // say an edit was lost meanwhile.
            if let error { chats[id]!.error = error }
        }
    }

    // recover returns what the user changed of a follow-up that oxd no longer
    // holds to the composer, and says so.
    private func recover(_ id: String, _ draft: FollowUpDraft) {
        guard draft.text != nil || !draft.added.isEmpty else { return }
        let changes = Outgoing(id: UUID().uuidString, text: draft.text ?? "", images: draft.added)
        chats[id]!.restore(changes, to: &texts[id, default: ""])
        chats[id]!.error = followUpGone
        draftChanged(id)
    }

    // reconcileFollowUpWork closes the session's editor when oxd no longer
    // holds its follow-up, whose changes return to the composer. A save in
    // flight is left to its reply.
    private func reconcileFollowUpWork(_ id: String) {
        guard let work = chats[id]?.followUpWork, let draft = work.editor,
            !followUps(id).contains(where: { $0.id == draft.id })
        else { return }
        switch work {
        case .editing:
            chats[id]!.followUpWork = nil
            recover(id, draft)
        case .saving:
            break
        case .removing(let row, _):
            chats[id]!.followUpWork = .removing(row, editing: nil)
            recover(id, draft)
        }
    }

    // MARK: Images

    // loadImage asks oxd for one of the selected session's stored images,
    // unless it is loading or loaded. While the link is down, it is asked for
    // on the next connection.
    public func loadImage(_ id: String) {
        let image = image(id)
        guard image.load == nil else { return }
        image.load = .loading
        ask(.readImage(id), for: .image(id))
    }

    // settleImage shows a loaded or refused image. A load the lost connection
    // cut off stays loading, to be asked for on the next.
    private func settleImage(_ id: String, _ outcome: Outcome) {
        switch outcome {
        case .reply(.image(let data)):
            images[id]?.load = imageType(data).map { .loaded(data, $0) } ?? .failed("can't show this image")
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

    // MARK: New session

    // Each new-session draft is a NewSession, its form, and the chat under
    // its ID, its text, images, error, and creation, which settleCreation
    // settles. It ends when its session is created, the user discards it, its
    // workspace is gone, or the selection leaves it with nothing in it. The
    // drafts the sidebar lists are saved in draftFolder.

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

    // canNewSession is whether a draft can show: oxd has told of its harnesses,
    // and there is a workspace.
    public var canNewSession: Bool {
        !harnesses.isEmpty && listing?.workspaces.isEmpty == false
    }

    // openNewSession shows an empty draft. The selected draft serves while
    // the sidebar does not list it, moving to workspace when one is given.
    // Otherwise a new draft starts in workspace, which the listing may have
    // yet to show, or else in the selected draft's or session's, or else the
    // first.
    public func openNewSession(workspace: String? = nil) {
        guard !harnesses.isEmpty, let listing else { return }
        if let draft = shownNewSession, draftLabels[draft.id] == nil {
            if let workspace {
                var form = draft.form
                form.workspaceID = workspace
                editNewSession(draft.id, form)
            }
            return
        }
        let selected = shownNewSession?.form.workspaceID
            ?? selectedSession.flatMap(session).map(listing.workspace(of:))
        guard let id = workspace ?? selected ?? byName(listing.workspaces).first?.id else { return }
        let draft = NewSession(form: settled(NewSessionForm(workspaceID: id, harness: harnesses[0].id)))
        newSessions.append(draft)
        select(item: .newSession(draft.id))
        askOffers(again: true)
    }

    // retryModels asks each harness that couldn't say what it offers again.
    public func retryModels() { askOffers() }

    // askOffers asks every harness what it offers, for the draft shown.
    private func askOffers(again: Bool = false) {
        guard shownNewSession != nil else { return }
        for harness in harnesses { askModels(harness.id, again: again) }
    }

    // askModels asks a harness what it offers, unless it is being asked, or
    // has said and need not say again. What it said stands until it does.
    private func askModels(_ harness: String, again: Bool = false) {
        guard !asking(.models(harness)) else { return }
        if case .offered? = offers[harness], !again { return }
        guard ask(.listModels(harness: harness), for: .models(harness)) else { return }
        if offers[harness]?.models.isEmpty != false { offers[harness] = .asking }
    }

    // askEfforts asks what the session's harness offers if it waits to switch
    // models, as the session lists only the efforts of the one it is on.
    private func askEfforts(_ id: String) {
        if let session = session(id), session.pending["model"] != nil { askModels(session.harness) }
    }

    private func settleModels(_ harness: String, _ outcome: Outcome) {
        switch outcome {
        case .reply(.models(let models)): offers[harness] = .offered(models)
        case .reply(.failure(let message)):
            // What it said before stands.
            if offers[harness] == .asking { offers[harness] = .failed(message) }
        case .lost: if offers[harness] == .asking { offers[harness] = nil }
        default: break
        }
        settleDrafts()
    }

    private func settleHarnesses(_ outcome: Outcome) {
        switch outcome {
        case .reply(.harnesses(let new)):
            harnesses = new
            // A draft can show before the harnesses are known.
            askOffers()
        case .reply(.failure(let message)): logger.error("list the harnesses: \(message, privacy: .public)")
        default: break
        }
    }

    private func askTicked() {
        if !asking(.ticked) { ask(.readChosenModels(.sessions), for: .ticked) }
    }

    private func settleTicked(_ outcome: Outcome) {
        switch outcome {
        case .reply(.chosenModels(let new)):
            ticked = new
            settleDrafts()
        case .reply(.failure(let message)): logger.error("read the models chosen: \(message, privacy: .public)")
        default: break
        }
    }

    // MARK: Models to choose

    // The settings choose the models the user picks from for a session of
    // their own, and those a child session can run on besides its parent's.
    // What pickers offer and drafts are on follows once the settings close, as
    // the user may have yet to choose the models the drafts are on.

    // openModelSettings asks oxd for what is chosen, and each harness for what
    // it offers.
    public func openModelSettings() {
        for purpose in Purpose.allCases where !asking(.choice(purpose)) && !asking(.choosing(purpose)) {
            ask(.readChosenModels(purpose), for: .choice(purpose))
        }
        for harness in harnesses { askModels(harness.id, again: true) }
    }

    public func closeModelSettings() { askTicked() }

    // offer is what the harness said it offers, nil until it is asked.
    public func offer(_ harness: String) -> Offered? { offers[harness] }

    private func settleChoice(_ purpose: Purpose, _ outcome: Outcome) {
        var choice = chosenModels[purpose] ?? ChosenModels()
        switch outcome {
        case .reply(.chosenModels(let models)): choice.settle(read: models)
        case .reply(.failure(let message)): choice.settle(accepted: false, message)
        default: return
        }
        chosenModels[purpose] = choice
    }

    // toggleModel chooses the model for purpose at every effort it takes, or
    // no longer.
    public func toggleModel(_ purpose: Purpose, _ model: HarnessModel) { choose(purpose) { $0.toggle(model) } }

    // toggleEffort chooses an effort of a model chosen for purpose, or no
    // longer.
    public func toggleEffort(_ purpose: Purpose, _ model: HarnessModel, _ effort: Choice) {
        choose(purpose) { $0.toggle(effort, of: model) }
    }

    // choose saves a change of the models chosen, one at a time.
    private func choose(_ purpose: Purpose, _ change: (inout ChosenModels) -> Void) {
        guard var choice = chosenModels[purpose], choice.known, !choice.saving else { return }
        change(&choice)
        if ask(.chooseModels(purpose, choice.ticked), for: .choosing(purpose)) { chosenModels[purpose] = choice }
    }

    // settleChoosing undoes a change refused or lost.
    private func settleChoosing(_ purpose: Purpose, _ outcome: Outcome) {
        switch outcome {
        case .reply(.failure(let message)): chosenModels[purpose]?.settle(accepted: false, message)
        case .lost: chosenModels[purpose]?.settle(accepted: false, lostConnection)
        default: chosenModels[purpose]?.settle(accepted: true)
        }
    }

    // modelGroups are the models a new session can run on, by harness.
    public var modelGroups: [ModelGroup] {
        OxKit.modelGroups(harnesses, offers: offers, ticked: ticked)
    }

    // settled is form on models the user picks from. It stays on what it
    // showed before, or else takes what the user last ran its harness on, where
    // that is among them. One on a harness with none of them moves to the first
    // with some. One whose model is gone waits for the user to choose another.
    private func settled(_ form: NewSessionForm) -> NewSessionForm {
        if OxKit.missingModel(offers[form.harness], form.picks) != nil { return form }
        var form = form
        if !OxKit.offers(ticked, harness: form.harness),
            let harness = harnesses.first(where: { OxKit.offers(ticked, harness: $0.id) }) {
            form.harness = harness.id
            form.picks = Picks()
        }
        guard case .offered(let models)? = offers[form.harness] else { return form }
        let last = lastPicks(form.harness)
        form.picks = picks(
            of: narrow(models, harness: form.harness, ticked: ticked),
            wanted: Picks(model: form.picks.model ?? last.model, effort: form.picks.effort ?? last.effort))
        return form
    }

    private func settleDrafts() {
        for index in newSessions.indices where !creating(newSessions[index].id) {
            let form = settled(newSessions[index].form)
            if form != newSessions[index].form { newSessions[index].form = form }
        }
        saveDrafts()
    }

    private func lastPicks(_ harness: String) -> Picks {
        OxKit.lastPicks(listing.map { Array($0.sessions.values) } ?? [], harness: harness)
    }

    // editNewSession replaces the draft's form while no creation is in
    // flight.
    public func editNewSession(_ id: String, _ form: NewSessionForm) {
        guard let index = newSessions.firstIndex(where: { $0.id == id }), !creating(id) else { return }
        let moved = form.workspaceID != newSessions[index].form.workspaceID
        newSessions[index].form = form
        saveDrafts()
        if moved { askSkills(id) }
    }

    // chooseModel picks a harness's model for the draft. It keeps its effort on
    // another model of its harness, and takes the one the user last ran another
    // harness on, where the model takes it.
    public func chooseModel(_ id: String, harness: String, model: String) {
        guard var form = newSession(id)?.form else { return }
        let effort = harness == form.harness ? form.picks.effort : lastPicks(harness).effort
        form.harness = harness
        form.picks = picks(
            of: narrow(offers[harness]?.models ?? [], harness: harness, ticked: ticked),
            wanted: Picks(model: model, effort: effort))
        editNewSession(id, form)
    }

    public func chooseEffort(_ id: String, _ effort: String) {
        guard var form = newSession(id)?.form else { return }
        form.picks.effort = effort
        editNewSession(id, form)
    }

    // missingModel is the draft's model, if its harness no longer offers it.
    public func missingModel(_ id: String) -> String? {
        newSession(id).flatMap { OxKit.missingModel(offers[$0.form.harness], $0.form.picks) }
    }

    // modelsFailure is why the draft's harness can't say what it offers.
    public func modelsFailure(_ id: String) -> String? {
        guard let form = newSession(id)?.form, case .failed(let message)? = offers[form.harness] else { return nil }
        return message
    }

    // canCreate is whether the draft can create its session: the link is up,
    // the draft holds text or images, nothing is in flight in its chat, and
    // its harness offers its model.
    public func canCreate(_ id: String) -> Bool {
        guard connection != nil, let draft = newSession(id) else { return false }
        let chat = chat(id)
        guard chat.request == nil, chat.sendable(self.draft(id)), !chat.isLoadingImages else { return false }
        guard case .offered? = offers[draft.form.harness] else { return false }
        return missingModel(id) == nil
    }

    // create takes the draft's prompt and starts a session with it.
    public func create(_ id: String) {
        guard canCreate(id), let form = newSession(id)?.form else { return }
        let prompt = take(id)
        let start = SessionStart(
            directory: form.workspaceID, harness: form.harness, settings: form.picks.settings, mode: form.mode,
            text: prompt.text, images: prompt.images.map(\.data))
        ask(.startSession(start), for: .creation(id))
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
        case .reply(.sessionStarted(let sessionID)):
            chats[sessionID] = chats.removeValue(forKey: id)
            texts[sessionID] = texts.removeValue(forKey: id)
            let shown = selection == .newSession(id)
            dropNewSession(id)
            // The session's transcript loads under the composer, with the
            // loading indicator, until its conversation arrives.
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
        forget { $0 == .creation(id) }
        newSessions.removeAll { $0.id == id }
        chats.removeValue(forKey: id)
        texts.removeValue(forKey: id)
        draftLabels.removeValue(forKey: id)
        if selection == .newSession(id) { select(item: nil) }
        saveDrafts()
    }

    // draftChanged saves what is unsent once that of a session or draft
    // changes. A draft is listed or unlisted by what it now holds.
    private func draftChanged(_ id: String) {
        if newSession(id) != nil { relabel(id) }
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

    // saveDrafts saves each draft's prompt, and what is composed for each
    // session, that holds more than whitespace or an image, when that set
    // changed since the last save.
    private func saveDrafts() {
        let sessions = Set(texts.keys).union(chats.keys).subtracting(newSessions.map(\.id)).sorted()
        let all = newSessions.map { (id: $0.id, form: Optional($0.form)) } + sessions.map { (id: $0, form: nil) }
        let drafts = all.compactMap { id, form -> SavedDraft? in
            let chat = chat(id)
            let text = draft(id)
            return chat.sendable(text) ? SavedDraft(id: id, form: form, text: text, images: chat.images) : nil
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

    // available is whether the link is up and nothing on the session is in
    // flight.
    private func available(_ id: String) -> Bool { connection != nil && !actions.contains { $0.session == id } }

    // canArchive is whether the session is not archived, and it and every
    // session beneath it are quiet, as oxd requires.
    public func canArchive(_ id: String) -> Bool { session(id)?.archived == false && canDelete(id) }

    // canDelete is whether the session, archived or not, and every session
    // beneath it are quiet, as oxd requires.
    public func canDelete(_ id: String) -> Bool {
        guard available(id), let listing, let session = session(id) else { return false }
        return listing.family(session).allSatisfy { !$0.isWorking }
    }

    // canUnarchive is whether the session is archived and its parent is not.
    public func canUnarchive(_ id: String) -> Bool {
        guard available(id), let session = session(id), session.archived else { return false }
        return session.parent.flatMap(self.session)?.archived != true
    }

    private func act(_ request: Request, _ action: ListAction) {
        if ask(request, for: .action(action)) { actions.insert(action) }
    }

    // settleAction ends the action. A refusal, or the lost connection, raises
    // the alert.
    private func settleAction(_ action: ListAction, _ outcome: Outcome) {
        actions.remove(action)
        switch outcome {
        case .reply(.failure(let message)): failure = message
        case .lost: failure = lostConnection
        default: break
        }
    }

    public func archive(_ id: String) {
        if canArchive(id) { act(.archive(session: id, true), .archive(id)) }
    }

    public func unarchive(_ id: String) {
        if canUnarchive(id) { act(.archive(session: id, false), .unarchive(id)) }
    }

    // canRename is whether the session has a title. A child goes by its name.
    public func canRename(_ id: String) -> Bool {
        guard connection != nil, let session = session(id) else { return false }
        return session.parent == nil
    }

    // askToRename opens the Rename prompt on the session's title.
    public func askToRename(_ id: String) {
        guard canRename(id), let session = session(id) else { return }
        renaming = Renaming(target: .session(id), text: session.title)
    }

    // askToDelete asks the user to confirm deleting the session.
    public func askToDelete(_ id: String) {
        guard canDelete(id), let listing, let session = session(id) else { return }
        deleting = Deletion(session: id, title: session.label, children: listing.family(session).count - 1)
    }

    // delete answers the question yes.
    public func delete() {
        guard let deletion = deleting else { return }
        deleting = nil
        change("Delete Session", .delete(session: deletion.session))
    }

    // dismissDeletion answers the question no.
    public func dismissDeletion() {
        deleting = nil
    }

    // dropUnlisted ends the chats of the sessions that were deleted, and their
    // requests. A selected one leaves nothing selected.
    private func dropUnlisted() {
        guard let listing else { return }
        let gone = Set(texts.keys).union(chats.keys).union(browsing.keys)
            .subtracting(listing.sessions.keys).subtracting(newSessions.map(\.id))
        forget {
            switch $0 {
            case .chat(let id), .followUp(let id), .answer(let id, _): gone.contains(id)
            default: false
            }
        }
        for id in gone {
            chats.removeValue(forKey: id)
            texts.removeValue(forKey: id)
            browsing.removeValue(forKey: id)
        }
        if let selectedSession, session(selectedSession) == nil { select(item: nil) }
        saveDrafts()
    }

    // MARK: Git changes

    // place is where directory stands in its repository, nil if it is in none
    // or oxd has yet to look there.
    public func place(of directory: String) -> Place? { repositories.place(of: directory) }

    // directories are those the sidebar shows the Git state of: every
    // workspace, and where every session works that is not archived.
    public var directories: [String] {
        guard let listing else { return [] }
        let working = listing.sessions.values.filter { !$0.archived }.map(\.directory)
        return Set(listing.workspaces.map(\.path) + working).sorted()
    }

    // survey has oxd look at the repositories directories are in, now and each
    // time the link comes up or the user returns to the app, as oxd sees only
    // what agents change. It calls surveyed after each look, and runs until its
    // task is cancelled.
    public func survey(_ directories: [String], surveyed: () -> Void = {}) async {
        for await watched in Observations({ @MainActor in self.connection != nil && self.frontmost }) where watched {
            let reply = await fetch(.refreshRepositories(directories: directories))
            if reply != nil, !Task.isCancelled { surveyed() }
        }
    }

    // followChanges shows the files that differ in the checkout, and again
    // each time oxd looks at it, until its task is cancelled.
    public func followChanges(
        in checkout: String, _ comparison: Comparison, show: (Loaded<[ChangedFile]>) -> Void
    ) async {
        await follow(checkout, .listChanges(checkout: checkout, comparison)) {
            if case .changes(let files) = $0 { show(.value(files)) }
            if case .failure(let message) = $0 { show(.failed(message)) }
        }
    }

    // followDiff shows how one of those files differs, as followChanges does
    // the files.
    public func followDiff(
        in checkout: String, _ comparison: Comparison, path: String, from: String?, show: (Loaded<FileDiff>) -> Void
    ) async {
        await follow(checkout, .readDiff(checkout: checkout, comparison, path: path, from: from)) {
            if case .diff(let diff) = $0 { show(.value(diff)) }
            if case .failure(let message) = $0 { show(.failed(message)) }
        }
    }

    // follow sends request at once, for each of oxd's looks at the repository
    // that path is in, if it is in one, and again on a new connection. It waits
    // for one reply before it asks again, so a later look's is always shown
    // last, and looks meanwhile cost one request.
    private func follow(_ path: String, _ request: Request, show: (Response) -> Void) async {
        enum Look: Equatable { case none, scan(Int?) }
        var shown = Look.none
        for await look in Observations({ @MainActor in
            self.connection == nil ? Look.none : .scan(self.place(of: path)?.scan)
        }) {
            if look == shown { continue }
            shown = look
            guard look != .none, let reply = await fetch(request), !Task.isCancelled else { continue }
            show(reply)
        }
    }

    // fetch is oxd's reply to request, or nil if the link is down or goes down
    // before it comes.
    private func fetch(_ request: Request) async -> Response? {
        guard let connection else { return nil }
        return await withCheckedContinuation { fetches[connection.send(request)] = $0 }
    }

    // MARK: Files

    // panes are the files open beside the selected session's chat.
    public var panes: Panes { selectedSession.flatMap { browsing[$0] }?.panes ?? Panes() }

    // arrange changes the selected session's panes.
    public func arrange(_ change: (inout Panes) -> Void) {
        guard let selectedSession else { return }
        var changed = panes
        change(&changed)
        if changed != panes { browsing[selectedSession, default: Browsing()].panes = changed }
    }

    // openFolders are the folders open in the selected session's tree.
    public var openFolders: Set<String> { selectedSession.flatMap { browsing[$0] }?.openFolders ?? [] }

    public func toggleFolder(_ path: String) {
        guard let selectedSession else { return }
        var folders = openFolders
        if folders.remove(path) == nil { folders.insert(path) }
        browsing[selectedSession, default: Browsing()].openFolders = folders
    }

    // followFolder shows what the folder has, and again as follow says, until
    // its task is cancelled.
    public func followFolder(_ path: String, show: (Loaded<[FolderEntry]>) -> Void) async {
        await follow(path, .listFolder(path)) {
            if case .folder(let entries) = $0 { show(.value(inOrder(entries))) }
            if case .failure(let message) = $0 { show(.failed(message)) }
        }
    }

    // followFile shows what the file holds, as followFolder does a folder.
    public func followFile(_ path: String, show: (Loaded<FileContents>) -> Void) async {
        await follow(path, .readFile(path)) {
            if case .text(let text) = $0 { show(.value(.text(text))) }
            if case .image(let data) = $0 { show(.value(.image(data))) }
            if case .failure(let message) = $0 { show(.failed(message)) }
        }
    }

    // findFiles finds the files that paths, which agents in directory wrote,
    // name, but for those found before. A file can come later, so each time
    // asks for the rest. What is asked for at once goes in one request, as oxd
    // may look through the whole directory for each.
    public func findFiles(_ paths: [String], in directory: String) {
        let missing = paths.filter { files[directory]?[$0] == nil }
        guard !missing.isEmpty else { return }
        let asking = finding[directory] != nil
        finding[directory, default: []].formUnion(missing)
        if !asking { Task { await findWaiting(in: directory) } }
    }

    private func findWaiting(in directory: String) async {
        let paths = finding.removeValue(forKey: directory)!.sorted()
        // Without an answer they stay text.
        guard case .foundFiles(let found)? = await fetch(.findFiles(directory: directory, paths: paths)) else { return }
        let named = zip(paths, found).compactMap { path, file in file.map { (path, $0) } }
        if !named.isEmpty { files[directory, default: [:]].merge(named) { $1 } }
    }

    // MARK: Workspaces

    // oxd keeps the workspaces, which every device shares.

    public var canAddWorkspace: Bool { listing != nil && connection != nil }

    // addWorkspace adds the folder at path as a workspace. A draft that asked
    // for it moves there. Otherwise an empty one shows there, unless the user
    // has moved on meanwhile.
    public func addWorkspace(path: String, for draft: String? = nil) {
        if canAddWorkspace { ask(.addWorkspace(path), for: .adding(draft: draft, from: selection)) }
    }

    private func settleAdding(_ draft: String?, _ from: Selection?, _ outcome: Outcome) {
        switch outcome {
        case .reply(.workspace(let path)):
            if let draft {
                guard var form = newSession(draft)?.form else { return }
                form.workspaceID = path
                editNewSession(draft, form)
            } else if selection == from {
                openNewSession(workspace: path)
            }
        case .reply(.failure(let message)): failure = "Can’t Add Workspace: \(message)"
        case .lost: failure = lostConnection
        default: break
        }
    }

    // change sends a change of a workspace, or says that it can't.
    private func change(_ title: String, _ request: Request) {
        if !ask(request, for: .aside(title)) { failure = lostConnection }
    }

    // askToRenameWorkspace opens the Rename prompt on the workspace's shown
    // name.
    public func askToRenameWorkspace(_ id: String) {
        guard let workspace = listing?.workspace(id) else { return }
        renaming = Renaming(target: .workspace(id, folder: workspace.folderName), text: workspace.displayName)
    }

    public func editRenaming(_ text: String) {
        renaming?.text = text
    }

    // rename closes the Rename prompt and names what it is for. An empty name,
    // or the folder's, leaves a workspace the folder's. An empty title leaves
    // a session the one it has.
    public func rename() {
        guard let prompt = renaming else { return }
        renaming = nil
        let text = prompt.text.trimmingCharacters(in: .whitespacesAndNewlines)
        switch prompt.target {
        case .workspace(let id, let folder):
            change("Rename Workspace", .renameWorkspace(id, name: text.isEmpty || text == folder ? nil : text))
        case .session(let id):
            if !text.isEmpty { change("Rename Session", .setTitle(session: id, text)) }
        }
    }

    public func dismissRenaming() {
        renaming = nil
    }

    // canRemoveWorkspace is whether the workspace has no sessions, archived
    // ones included, and the sidebar lists no draft in it.
    public func canRemoveWorkspace(_ id: String) -> Bool {
        listing?.hasSessions(id) == false
            && !newSessions.contains { $0.form.workspaceID == id && draftLabels[$0.id] != nil }
    }

    // askToRemoveWorkspace asks the user to confirm removing the workspace.
    public func askToRemoveWorkspace(_ id: String) {
        if canRemoveWorkspace(id) { removing = listing?.workspace(id) }
    }

    // removeWorkspace answers the question yes.
    public func removeWorkspace() {
        guard let workspace = removing else { return }
        removing = nil
        change("Remove Workspace", .removeWorkspace(workspace.id))
    }

    // dismissRemoval answers the question no.
    public func dismissRemoval() {
        removing = nil
    }

    // dropHomelessDrafts ends the drafts whose workspace is gone.
    private func dropHomelessDrafts() {
        for draft in newSessions where listing?.workspace(draft.form.workspaceID) == nil { dropNewSession(draft.id) }
    }

    public func dismissFailure() {
        failure = nil
    }

    // MARK: Applying oxd's lines

    // Apply consecutive changes of the conversation together, before the next
    // other line can read or replace the live transcript.
    func apply(_ batch: [Inbound], from connection: Connection) {
        guard self.connection === connection else { return }
        var changes: [Response] = []
        func flush() {
            if !changes.isEmpty, case .live(let id, let live) = transcript {
                live.apply(changes)
                reconcile(id, live)
                askMatches()
            }
            changes.removeAll(keepingCapacity: true)
        }
        for inbound in batch {
            guard case .response(let id, let response) = inbound else {
                flush()
                if case .closed(let reason) = inbound { disconnected(reason) }
                return
            }
            if let opening, id == opening.id, opening.arriving == nil {
                changes.append(response)
                continue
            }
            flush()
            switch id {
            case opening?.id: converse(response)
            case earlier?.id: recall(response)
            case watch?.id: follow(response)
            case repositoryWatch:
                if case .repository(let repository, let scan) = response { repositories.put(repository, scan: scan) }
            default: settle(id, response)
            }
        }
        flush()
    }

    // follow applies a line of the watch: to what arrives until the snapshot
    // ends, and to the listing from then on.
    private func follow(_ response: Response) {
        switch response {
        case .session(let session):
            guard watch!.arriving == nil else {
                watch!.arriving!.listing.put(session)
                return
            }
            let last = listing?.sessions[session.id]
            listing?.put(session)
            notify(of: session, after: last)
            withdrawNotices()
            if session.id == selectedSession {
                askEfforts(session.id)
                markSeen()
            }
        case .sessionsDeleted(let ids):
            listing?.remove(ids)
            dropUnlisted()
            withdrawNotices()
        case .workspaces(let new):
            guard watch!.arriving == nil else {
                watch!.arriving!.listing.workspaces = new
                return
            }
            listing?.workspaces = new
            dropHomelessDrafts()
        case .usage(let new):
            if watch!.arriving == nil { replace(new, in: &usage) } else { replace(new, in: &watch!.arriving!.usage) }
        case .snapshotEnd: settleListing()
        case .failure(let message): logger.error("watch the sessions: \(message, privacy: .public)")
        default: break
        }
    }

    private func replace(_ new: Usage, in usage: inout [Usage]) {
        usage.removeAll { $0.harness == new.harness && $0.models == new.models }
        usage.append(new)
    }

    // settleListing replaces the listing whole. A draft whose workspace is
    // gone ends, and so does what the user composed for a deleted session.
    private func settleListing() {
        guard let arrived = watch?.arriving else { return }
        watch!.arriving = nil
        listing = arrived.listing
        usage = arrived.usage
        dropHomelessDrafts()
        dropUnlisted()
        settleDrafts()
        withdrawNotices()
        if let id = selection?.chat {
            askEfforts(id)
            // A slash token typed before the listing arrived asked nothing.
            askSkills(id)
        }
        markSeen()
    }

    // notify posts what the user should hear of a session's change: a call
    // that began to wait for approval, unless they are looking at the session,
    // and what became unread, unless the app is in front.
    private func notify(of session: Session, after last: Session?) {
        guard let notifier else { return }
        func post(_ key: NoticeKey, _ body: String) {
            notified.insert(key)
            notifier.post(Notice(key: key, title: session.label, body: body))
        }
        if session.asking, last?.asking != true, !isViewed(session.id) {
            post(.approval(session.id), "Waiting for approval")
        }
        if let unread = session.unread, unread != last?.unread, !frontmost {
            post(.turn(session.id), session.failure ?? "Turn ended")
        }
    }

    private func isViewed(_ id: String) -> Bool { frontmost && selectedSession == id && !chatCovered }

    private func viewedChanged() {
        markSeen()
        withdrawNotices()
    }

    // withdrawNotices withdraws each notice that no longer holds: its session
    // no longer asks, or the user is looking at it, or it is read on any
    // device.
    private func withdrawNotices() {
        for key in notified {
            let session = session(key.session)
            let holds = switch key {
            case .approval(let id): session?.asking == true && !isViewed(id)
            case .turn: session?.unread != nil
            }
            if holds { continue }
            notified.remove(key)
            notifier?.withdraw(key)
        }
    }

    // isUnread is whether the session's list row shows it unread: it has
    // something unread that no request in flight marks read.
    public func isUnread(_ id: String) -> Bool {
        guard let unread = session(id)?.unread else { return false }
        return !marking.contains(MarkRead(session: id, unread: unread))
    }

    // markSeen marks the selected session read when the user sees it: its
    // transcript is live and shown, and the app is in front.
    private func markSeen() {
        guard case .live(let id, _) = transcript, isViewed(id), let unread = session(id)?.unread else { return }
        let mark = MarkRead(session: id, unread: unread)
        guard !marking.contains(mark) else { return }
        if ask(.markRead(session: id, unread: unread), for: .markRead(mark)) { marking.insert(mark) }
    }

    // settleMarkRead ends the mark. The session's change says that it is read.
    // A refusal or the lost connection leaves it unread until the next one
    // decides again.
    private func settleMarkRead(_ mark: MarkRead, _ outcome: Outcome) {
        marking.remove(mark)
        if case .reply(.failure(let message)) = outcome {
            logger.error("mark session \(mark.session, privacy: .public) read: \(message, privacy: .public)")
        }
    }
}

// imageType is the type of the image that data holds, nil when it holds none.
private func imageType(_ data: Data) -> UTType? {
    CGImageSourceCreateWithData(data as CFData, nil).flatMap(CGImageSourceGetType).flatMap { UTType($0 as String) }
}
