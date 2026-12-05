import Foundation
import Observation
import os

private let logger = Logger(subsystem: "com.kkestell.ox", category: "store")

// Link is the store's connection to oxd. Only a live connection can send
// requests. A dial in progress leaves the link down.
public enum Link {
    case down(error: String?)
    case up(Connection)
}

// TranscriptLoad is the selected session's transcript. While loading, the
// previous transcript, from before a reconnect, stays shown; request is nil
// until a connection sends session/get.
public enum TranscriptLoad: Sendable {
    case none
    case loading(String, request: RequestID?, previous: Transcript?)
    case failed(String, String)
    case live(String, Transcript)

    // shown is the transcript the detail shows: the live one, or while
    // loading the previous one, so one view shows the session across a
    // reload.
    public var shown: (id: String, transcript: Transcript)? {
        switch self {
        case .live(let id, let transcript), .loading(let id, _, let transcript?): (id, transcript)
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

// ImageLoad is a stored image the transcript shows: loading, with its
// session/image request or nil while the link is down, loaded, or refused.
public enum ImageLoad: Sendable, Equatable {
    case loading(RequestID?)
    case loaded(Data)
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
}

// NoticeKey is what a notification stands for: an approval a session waits
// on, or a session's latest unread turn. A later turn's notice replaces the
// session's earlier one.
public enum NoticeKey: Sendable, Hashable {
    case approval(String)
    case turn(String)

    // identifier is the notification's identifier.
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
public struct MarkRead: Sendable, Equatable {
    public let session: String
    public let through: Int64
}

// ListAction is a sidebar request in flight, by its target.
public enum ListAction: Sendable, Equatable {
    case archive(String)
    case unarchive(String)
    case pin(String)
    case unpin(String)
    case destroy(String)
    case addWorkspace
    case removeWorkspace(String)

    var target: String? {
        switch self {
        case .archive(let id), .unarchive(let id), .pin(let id), .unpin(let id), .destroy(let id),
            .removeWorkspace(let id):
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

// Notifier shows a Notice outside the app, and takes it back.
@MainActor
public protocol Notifier {
    func post(_ notice: Notice)
    func withdraw(_ key: NoticeKey)
}

// Store owns everything the app shows, and applies oxd's lines in the order
// oxd sent them, on the main actor. A session/get reply includes every update
// oxd sent before it, so the store drops the selected session's updates while
// the reply is pending and applies those after it. A workspace/list reply
// replaces the listing whole, and a harness/list reply the catalog. Each
// session has one chat holding its unsent text and its one request in flight;
// the store sends only on the user's say. The new-session draft and each
// sidebar action in flight live here too, and every request ends by its reply
// or by the lost connection.
@MainActor
@Observable
public final class Store {
    public private(set) var link: Link = .down(error: nil)
    public private(set) var listing: Listing?
    public private(set) var selection: String?
    // selectionGroup is the group of the sidebar row the user last chose,
    // which tells the selection's rows apart when it shows in two groups.
    private var selectionGroup: SidebarGroup?
    public private(set) var transcript: TranscriptLoad = .none
    public private(set) var catalog: Catalog?
    // skills are the user's skills as of the last skill/list reply.
    public private(set) var skills: [Skill] = []
    // iphone is oxd's iPhone listener as of the last iphone/addresses reply.
    public private(set) var iphone: Loaded<IPhoneListener>?
    // openRouterKey is whether oxd has an OpenRouter API key, as of the last
    // openrouter/get reply and the changes made since, and openRouterError
    // why oxd refused the last change, until the key's state is read again.
    public private(set) var openRouterKey: Loaded<OpenRouterKey>?
    public private(set) var openRouterError: String?
    // openRouterRequest is the pending openrouter/get, set, or clear.
    private var openRouterRequest: RequestID?
    // section is the part of the session list the sidebar shows.
    public var section: SidebarSection = .workspaces
    // collapsed are the workspaces the user closed in the sidebar.
    public private(set) var collapsed: Set<SidebarGroup> = []
    // toggledFamilies are the session rows whose children the user showed or
    // hid against familyOpen's default.
    public private(set) var toggledFamilies: Set<SidebarRow> = []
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
    // newSession is the new-session draft, shown while nothing is selected.
    public private(set) var newSession: NewSession?
    // actions are the sidebar requests in flight.
    public private(set) var actions: [RequestID: ListAction] = [:]
    // marking are the session/mark_read requests in flight. A session whose
    // listed unread position one covers shows read meanwhile.
    public private(set) var marking: [RequestID: MarkRead] = [:]
    // failure is the alert's message: why oxd refused an action.
    public private(set) var failure: String?
    // confirmation is the question waiting on the user.
    public private(set) var confirmation: Confirmation?
    // images are the selected session's stored images the transcript has
    // shown, by image ID, loaded on demand. Each is observed on its own.
    @ObservationIgnored private var images: [String: StoredImage] = [:]
    // shownImage is the stored image open at full size.
    public private(set) var shownImage: String?
    // folders are the selected session's folders the file tree has listed,
    // by path relative to its directory, "" for the directory itself; a
    // folder not yet listed is missing. Each listing is in fileOrder.
    public private(set) var folders: [String: Loaded<[FolderEntry]>] = [:]
    // expanded are the folders the file tree shows open.
    public private(set) var expanded: Set<String> = []
    // openFile is the path of the selected session's file shown, and
    // fileText its text, nil until it is read.
    public private(set) var openFile: String?
    public private(set) var fileText: Loaded<String>?

    // listRequest is the pending workspace/list, whose reply replaces the
    // listing.
    @ObservationIgnored private var listRequest: RequestID?
    @ObservationIgnored private var catalogRequest: RequestID?
    // skillsRequest is the pending skill/list, whose reply replaces skills.
    @ObservationIgnored private var skillsRequest: RequestID?
    // iphoneRequest is the pending iphone/addresses, whose reply replaces
    // iphone.
    @ObservationIgnored private var iphoneRequest: RequestID?
    @ObservationIgnored private var retry: Task<Void, Never>?
    // fileRequests are the file browser's requests in flight, and
    // unsentFiles those that wait for the next connection.
    @ObservationIgnored private var fileRequests: [RequestID: FileTarget] = [:]
    @ObservationIgnored private var unsentFiles: Set<FileTarget> = []
    @ObservationIgnored private let dial: @MainActor () async throws -> Connection
    // reader dials and then applies the connection's batches; nil while no
    // dial or connection is in progress.
    @ObservationIgnored private var reader: Task<Void, Never>?
    @ObservationIgnored private let retryDelay: Duration
    @ObservationIgnored private let notifier: (any Notifier)?
    // notified holds each notice posted and not yet withdrawn, and its
    // session.
    @ObservationIgnored private var notified: [NoticeKey: String] = [:]

    public init(
        dial: @escaping @MainActor () async throws -> Connection, retryDelay: Duration,
        notifier: (any Notifier)? = nil
    ) {
        self.dial = dial
        self.retryDelay = retryDelay
        self.notifier = notifier
    }

    public convenience init(host: String, port: UInt16, retryDelay: Duration) {
        self.init(dial: { try await OxKit.dial(host: host, port: port) }, retryDelay: retryDelay)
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
                for await batch in connection.batches {
                    self?.apply(batch, from: connection)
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

    // failedToConnect shows why a dial failed and schedules the next.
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

    private func connected(_ connection: Connection) {
        link = .up(connection)
        listRequest = connection.send(.workspaceList)
        catalogRequest = connection.send(.harnessList)
        if let creation = newSession, case .unknown = creation.repository {
            newSession!.repository = .unknown(connection.send(.workspaceGet(creation.form.workspaceID)))
        }
        for (id, image) in images where image.load == .loading(nil) {
            image.load = .loading(connection.send(.sessionImage(selection!, imageID: id)))
        }
        for target in unsentFiles { fetch(target) }
        switch transcript {
        case .none:
            break
        case .loading(let id, _, let previous):
            transcript = .loading(id, request: connection.send(.sessionGet(id)), previous: previous)
        case .failed(let id, _):
            transcript = .loading(id, request: connection.send(.sessionGet(id)), previous: nil)
        case .live(let id, let current):
            transcript = .loading(id, request: connection.send(.sessionGet(id)), previous: current)
        }
    }

    // select selects a session, or none, and loads its transcript, showing
    // previous until it loads. The previous session's images and files are
    // dropped.
    public func select(_ id: String?, previous: Transcript? = nil) {
        guard id != selection else { return }
        selection = id
        selectionGroup = nil
        images = [:]
        shownImage = nil
        folders = [:]
        expanded = []
        openFile = nil
        fileText = nil
        fileRequests = [:]
        unsentFiles = []
        guard let id else {
            transcript = .none
            return
        }
        transcript = .loading(id, request: connection?.send(.sessionGet(id)), previous: previous)
    }

    // select(row) selects the session of a sidebar row, and that row.
    public func select(row: SidebarRow?) {
        select(row?.session)
        selectionGroup = row?.group
    }

    // selectedRow is the selection's row in the sidebar: the one the user
    // chose while it shows, otherwise its first shown row. A chosen row the
    // section stops showing stays selected, so on iPhone the session stays
    // open.
    public var selectedRow: SidebarRow? {
        guard let selection else { return nil }
        let rows = sidebarOrder(sessionGroups, section: section, collapsed: collapsed, toggled: toggledFamilies)
        let chosen = selectionGroup.map { SidebarRow(group: $0, session: selection) }
        if let chosen, rows.contains(chosen) { return chosen }
        return rows.first { $0.session == selection } ?? chosen
    }

    public func toggleCollapsed(_ group: SidebarGroup) {
        if collapsed.remove(group) == nil { collapsed.insert(group) }
    }

    // toggleFamily shows or hides the sessions beneath a session's row.
    public func toggleFamily(_ row: SidebarRow) {
        if toggledFamilies.remove(row) == nil { toggledFamilies.insert(row) }
    }

    // hidden are the workspaces and sessions the sidebar leaves out while
    // their removal is in flight.
    public var hidden: Set<String> {
        Set(actions.values.filter(\.hides).compactMap(\.target))
    }

    // shownWorkspaces are the workspaces not being removed, by name.
    public var shownWorkspaces: [Workspace] {
        sessionGroups.workspaces.map(\.workspace)
    }

    // sessionGroups is what the sidebar lists.
    public var sessionGroups: SessionGroups {
        guard let listing else { return .empty }
        return OxKit.sessionGroups(listing, hidden: hidden)
    }

    // sidebarNeighbor is the shown row beside the selected one, or the first
    // or last shown one when the selection is not shown.
    private func sidebarNeighbor(forward: Bool) -> SidebarRow? {
        let order = sidebarOrder(sessionGroups, section: section, collapsed: collapsed, toggled: toggledFamilies)
        guard let at = selectedRow.flatMap({ order.firstIndex(of: $0) }) else {
            return forward ? order.first : order.last
        }
        let next = forward ? at + 1 : at - 1
        return order.indices.contains(next) ? order[next] : nil
    }

    public var canSelectNext: Bool { sidebarNeighbor(forward: true) != nil }
    public var canSelectPrevious: Bool { sidebarNeighbor(forward: false) != nil }
    public func selectNext() { if let row = sidebarNeighbor(forward: true) { select(row: row) } }
    public func selectPrevious() { if let row = sidebarNeighbor(forward: false) { select(row: row) } }

    // chat is the session's chat.
    public func chat(_ id: String) -> Chat { chats[id] ?? Chat() }

    // draft is the session's unsent text.
    public func draft(_ id: String) -> String { texts[id] ?? "" }

    // setDraft changes the session's unsent text. A draft that becomes a
    // slash token in a session offering skills asks oxd for the skills, so the
    // menu that opens reflects the skills directory now.
    public func setDraft(_ id: String, _ text: String) {
        let opening = slashToken(draft(id)) == nil && slashToken(text) != nil
        texts[id] = text
        if opening, skillsRequest == nil, let connection, offersSkills(id) {
            skillsRequest = connection.send(.skillList)
        }
    }

    // loadIPhone asks oxd for the iPhone listener when the link is up and no
    // request is pending.
    public func loadIPhone() {
        guard iphoneRequest == nil, let connection else { return }
        iphoneRequest = connection.send(.iphoneAddresses)
    }

    // openRouterBusy is whether an openrouter request is in flight, during
    // which the key can be neither saved nor removed.
    public var openRouterBusy: Bool { openRouterRequest != nil }

    // loadOpenRouterKey asks oxd whether it has an OpenRouter API key when
    // the link is up and no request is pending.
    public func loadOpenRouterKey() {
        guard openRouterRequest == nil, let connection else { return }
        openRouterRequest = connection.send(.openRouterGet)
    }

    // saveOpenRouterKey stores key in oxd, showing it stored at once.
    public func saveOpenRouterKey(_ key: String) {
        guard openRouterRequest == nil, openRouterKey == .value(.absent), let connection else { return }
        openRouterError = nil
        openRouterKey = .value(.saving)
        openRouterRequest = connection.send(.openRouterSet(key))
    }

    // removeOpenRouterKey removes oxd's key, showing it gone at once.
    public func removeOpenRouterKey() {
        guard openRouterRequest == nil, openRouterKey == .value(.present), let connection else { return }
        openRouterError = nil
        openRouterKey = .value(.removing)
        openRouterRequest = connection.send(.openRouterClear)
    }

    // offeredSkills are the skills the session's draft completes to. Only a
    // Claude session, or a new-session draft with Claude chosen, offers any,
    // and none while an approval takes the draft's place.
    public func offeredSkills(_ id: String) -> [Skill] {
        offersSkills(id) && front(id) == nil ? matchingSkills(draft: draft(id), skills: skills) : []
    }

    // chooseSkill replaces the session's draft with the skill's command.
    public func chooseSkill(_ id: String, _ skill: Skill) {
        setDraft(id, skill.command)
    }

    private func offersSkills(_ id: String) -> Bool {
        let harness = id == NewSession.chatKey ? newSession?.form.harness : session(id)?.harness
        return harness == "claude"
    }

    // sendable is whether the session's draft holds more than whitespace or
    // an image.
    public func sendable(_ id: String) -> Bool { chat(id).sendable(draft(id)) }

    // canAttach is whether images can attach to the session's draft: not
    // while an approval takes the draft's place.
    public func canAttach(_ id: String) -> Bool { front(id) == nil }

    // Start the load in the receiving chat. If the draft moves, its chat
    // brings the load with it. Discarding the chat also discards its loads.
    public func beginAttachment(_ id: String) -> AttachmentCompletion {
        guard (id == NewSession.chatKey && newSession != nil) || session(id) != nil else { return { _ in } }
        let load = UUID()
        chats[id, default: Chat()].imageLoads.insert(load)
        return { [weak self] result in
            guard let self, let destination = self.chats.first(where: { $0.value.imageLoads.contains(load) })?.key
            else { return }
            self.chats[destination]!.imageLoads.remove(load)
            self.attach(destination, result)
        }
    }

    // attach adds images to the session's draft, or shows why they were
    // refused.
    func attach(_ id: String, _ data: Result<[Data], AttachError>) {
        switch data.flatMap({ OxKit.attach($0, to: chat(id).images) }) {
        case .success(let images):
            chats[id, default: Chat()].images = images
            chats[id]!.error = nil
        case .failure(let error):
            chats[id, default: Chat()].error = error.message
        }
    }

    // detach removes an image from the session's draft.
    public func detach(_ id: String, _ image: String) {
        chats[id]?.images.removeAll { $0.id == image }
    }

    private func session(_ id: String) -> Session? { listing?.sessions[id] }

    // connection is the link's live connection, or nil unless the link is up.
    private var connection: Connection? {
        if case .up(let connection) = link { connection } else { nil }
    }

    // free is the session and its live transcript when the link is up, the
    // session is not archived, and no request of the session's is in flight.
    private func free(_ id: String) -> (live: Transcript, session: Session)? {
        guard connection != nil, case .live(id, let live) = transcript, let session = session(id), !session.archived,
            chat(id).request == nil
        else { return nil }
        return (live, session)
    }

    // canSend is whether a prompt can go: nothing is in flight, the harness
    // has taken every input before it, and no approval takes the draft's
    // place. The new-session draft sends by creating its session.
    public func canSend(_ id: String) -> Bool {
        if id == NewSession.chatKey { return canCreate }
        guard let (live, _) = free(id), front(id) == nil else { return false }
        let chat = chat(id)
        return live.queued.isEmpty && chat.sendable(draft(id)) && !chat.isLoadingImages
    }

    // canStop is whether the session works and nothing is in flight.
    public func canStop(_ id: String) -> Bool {
        free(id) != nil && isWorking(id)
    }

    // isWorking is whether the session runs a turn or waits on an approval.
    public func isWorking(_ id: String) -> Bool {
        session(id)?.state == .running || session(id)?.state == .requiresAction
    }

    // canConfigure is whether a setting can change: oxd refuses one while a
    // turn runs.
    public func canConfigure(_ id: String) -> Bool {
        guard let state = free(id)?.session.state else { return false }
        return state == .idle || state == .background || state == .parked
    }

    // settings are the settings the session shows: oxd's, with the change in
    // flight laid over them.
    public func settings(_ id: String) -> Settings? {
        guard case .live(id, let live) = transcript else { return nil }
        return chat(id).pending?.applied(to: live.settings) ?? live.settings
    }

    // usage is the shown session's subscription usage, empty until a turn
    // reports it.
    public func usage(_ id: String) -> [UsageWindow] {
        guard case .live(id, let live) = transcript else { return [] }
        return live.usage
    }

    // settingMenus are the session's model, effort, and permission mode menus.
    // Effort changes only with two or more efforts to choose from.
    public func settingMenus(_ id: String) -> [SettingMenu] {
        guard let session = session(id), let settings = settings(id), let catalog else { return [] }
        let models = catalog.harnesses[session.harness]?.models ?? []
        let efforts = models.first { $0.id == settings.model }?.efforts ?? []
        let pending = chat(id).pending?.field
        let enabled = canConfigure(id)
        func menu(
            _ field: SettingsPatch.Field, _ title: String, _ choices: [Option], _ current: String, _ enabled: Bool
        ) -> SettingMenu {
            let shown = current.isEmpty || choices.contains { $0.id == current }
                ? choices : choices + [Option(id: current, name: current)]
            return SettingMenu(
                field: field, title: title, choices: shown, current: current, pending: pending == field,
                enabled: enabled)
        }
        return [
            menu(.model, "Model", models.map { Option(id: $0.id, name: $0.name) }, settings.model, enabled),
            menu(.effort, "Effort", efforts, settings.effort, enabled && efforts.count >= 2),
            menu(.permissionMode, "Permission Mode", catalog.permissionModes, settings.permissionMode, enabled),
        ]
    }

    // send takes the draft out of the composer and sends it as a prompt.
    public func send(_ id: String) {
        if id == NewSession.chatKey { return create() }
        guard canSend(id), let connection else { return }
        let prompt = chats[id, default: Chat()].take(&texts[id, default: ""])
        chats[id]!.request = .send(connection.send(prompt.request(id)), prompt)
        chats[id]!.error = nil
    }

    // configure changes one setting of the session.
    public func configure(_ id: String, _ patch: SettingsPatch) {
        guard canConfigure(id), let connection else { return }
        chats[id, default: Chat()].request = .configure(connection.send(.sessionConfigure(id, patch)), patch)
        chats[id]!.error = nil
    }

    // interrupt asks the session to stop its turn.
    public func interrupt(_ id: String) {
        guard canStop(id), let connection else { return }
        chats[id, default: Chat()].request = .interrupt(connection.send(.sessionInterrupt(id)))
        chats[id]!.error = nil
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
        guard canAnswer(id, approval), let connection else { return }
        let request = connection.send(.sessionApprove(id, requestID: approval.id, response))
        chats[id, default: Chat()].answering[approval.id] = .sending(request)
        chats[id]!.error = nil
    }

    // front is the session's top approval card.
    public func front(_ id: String) -> Approval? { waiting(id).first }

    // canAllow is whether the approval can be allowed: it is a permission
    // card, not a form, and no reply is typed.
    public func canAllow(_ id: String, _ approval: Approval) -> Bool {
        canAnswer(id, approval) && approval.questions == nil && !draft(id, approval).replied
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

    // MARK: Images

    // loadImage asks oxd for one of the selected session's stored images,
    // unless it is loading or loaded. While the link is down, it is asked for
    // on the next connection.
    public func loadImage(_ id: String) {
        let image = image(id)
        guard let selection, image.load == nil else { return }
        image.load = .loading(connection?.send(.sessionImage(selection, imageID: id)))
    }

    // image is the stored image's entry. It is made, not yet loading, the
    // first time a view asks, so the view observes the load from its start.
    public func image(_ id: String) -> StoredImage {
        if let image = images[id] { return image }
        let image = StoredImage()
        images[id] = image
        return image
    }

    public func showImage(_ image: String) {
        shownImage = image
    }

    public func dismissImage() {
        shownImage = nil
    }

    // MARK: Files

    // refreshFiles lists the selected session's directory and each expanded
    // folder again, keeping what the tree shows until the new listings
    // arrive.
    public func refreshFiles() {
        fetch(.folder(""))
        for path in expanded { fetch(.folder(path)) }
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
        guard selection != nil else { return }
        if openFile != path {
            closeFile()
            openFile = path
        }
        fetch(.file(path))
    }

    public func closeFile() {
        openFile = nil
        fileText = nil
        fileRequests = fileRequests.filter { if case .file = $0.value { false } else { true } }
        unsentFiles = unsentFiles.filter { if case .file = $0 { false } else { true } }
    }

    // fetch sends the request for target unless one is in flight. While the
    // link is down, it is sent on the next connection.
    private func fetch(_ target: FileTarget) {
        guard let selection, !fileRequests.values.contains(target) else { return }
        guard let connection else {
            unsentFiles.insert(target)
            return
        }
        unsentFiles.remove(target)
        let request: Request = switch target {
        case .folder(let path): .sessionListFolder(selection, path: path)
        case .file(let path): .sessionReadFile(selection, path: path)
        }
        fileRequests[connection.send(request)] = target
    }

    private func applyFileReply(_ target: FileTarget, _ reply: Reply) {
        switch (target, reply) {
        case (.folder(let path), .folder(let entries)):
            folders[path] = .value(fileOrder(entries))
        case (.folder(let path), .failure(let message)):
            folders[path] = .failed(message)
        case (.file(let path), .file(let text)) where path == openFile:
            fileText = .value(text)
        case (.file(let path), .failure(let message)) where path == openFile:
            fileText = .failed(message)
        default:
            break
        }
    }

    // MARK: New session

    // shownNewSession is the new-session draft while it is shown: nothing is
    // selected.
    public var shownNewSession: NewSession? { selection == nil ? newSession : nil }

    // creatingNewSession is whether the draft's creation is in flight.
    public var creatingNewSession: Bool {
        guard newSession != nil, case .create = chats[NewSession.chatKey]?.request else { return false }
        return true
    }

    // canNewSession is whether the draft can show: the catalog is loaded and a
    // workspace is shown.
    public var canNewSession: Bool {
        catalog != nil && !shownWorkspaces.isEmpty
    }

    // openNewSession shows the draft. Without one, it starts one in workspace,
    // or else in the selected session's, or else the first, and asks oxd
    // whether it is in a repository. A kept draft moves to workspace when one
    // is given.
    public func openNewSession(workspace: String? = nil) {
        guard canNewSession, let catalog else { return }
        let shown = shownWorkspaces
        if var form = newSession?.form {
            if let workspace, shown.contains(where: { $0.id == workspace }) {
                form.workspaceID = workspace
                editNewSession(form)
            }
        } else {
            let wanted = workspace ?? selection.flatMap { session($0)?.workspaceID }
            let id = shown.first { $0.id == wanted }?.id ?? shown[0].id
            newSession = NewSession(
                form: NewSessionForm(workspaceID: id, defaults: catalog.defaults),
                repository: .unknown(connection?.send(.workspaceGet(id))))
        }
        select(nil)
    }

    // editNewSession replaces the draft's form while no creation is in
    // flight. A new workspace takes a new question about its repository; the
    // answer about the old one no longer matches and is ignored.
    public func editNewSession(_ form: NewSessionForm) {
        guard var draft = newSession, !creatingNewSession else { return }
        if form.workspaceID != draft.form.workspaceID {
            draft.repository = .unknown(connection?.send(.workspaceGet(form.workspaceID)))
        }
        draft.form = form
        newSession = draft
    }

    // The link and repository probe must be ready, the draft must contain
    // text or images, and the composer must have no work in flight.
    public var canCreate: Bool {
        guard connection != nil, let draft = newSession, case .known = draft.repository else { return false }
        let chat = chat(NewSession.chatKey)
        return chat.request == nil && chat.sendable(self.draft(NewSession.chatKey)) && !chat.isLoadingImages
    }

    // create takes the draft's prompt and sends it in session/create with its
    // settings, and a worktree only when the user chose one in a repository.
    public func create() {
        guard canCreate, let connection, let draft = newSession else { return }
        let key = NewSession.chatKey
        let form = draft.form
        let prompt = chats[key, default: Chat()].take(&texts[key, default: ""])
        let request = connection.send(
            .sessionCreate(
                Creation(
                    workspaceID: form.workspaceID, harness: form.harness, model: form.model, effort: form.effort,
                    permissionMode: form.permissionMode, worktree: form.worktree && draft.offersWorktree, prompt: prompt)))
        chats[key]!.request = .create(request, prompt)
        chats[key]!.error = nil
    }

    // applyCreationReply settles the draft's creation. A new session takes the
    // draft's chat and text, holding the sent prompt under the ID oxd gave it.
    // The draft ends, and the session is selected only if the draft is shown.
    // A refusal returns the request's prompt to the draft with the error.
    private func applyCreationReply(_ reply: Reply, prompt: Outgoing) {
        let key = NewSession.chatKey
        switch reply {
        case .created(let sessionID, let messageID):
            chats[sessionID] = chats.removeValue(forKey: key)
            texts[sessionID] = texts.removeValue(forKey: key)
            chats[sessionID]!.sent = Sent(messageID: messageID, prompt: prompt)
            let shown = shownNewSession != nil
            newSession = nil
            // The empty transcript keeps the pending prompt and the composer
            // in view until session/get answers.
            if shown { select(sessionID, previous: Transcript()) }
        case .failure(let message):
            chats[key]!.restore(prompt, to: &texts[key, default: ""])
            chats[key]!.error = message
        default:
            break
        }
    }

    // dropNewSession ends the draft and its chat, as its workspace is gone.
    private func dropNewSession() {
        guard newSession != nil else { return }
        chats.removeValue(forKey: NewSession.chatKey)
        texts.removeValue(forKey: NewSession.chatKey)
        newSession = nil
    }

    // MARK: Sidebar actions

    // busy is whether an action on target is in flight.
    public func busy(_ target: String) -> Bool {
        actions.values.contains { $0.target == target }
    }

    // family is the session and every session beneath it.
    private func family(_ session: Session) -> [Session] {
        [session] + children(session.id).flatMap(family)
    }

    private func children(_ id: String) -> [Session] {
        listing?.sessions.values.filter { $0.parentID == id } ?? []
    }

    // canArchive is whether the session is not archived, and it and every
    // session beneath it are idle, background, or parked.
    public func canArchive(_ id: String) -> Bool {
        session(id)?.archived == false && familyFree(id)
    }

    // available is whether the link is up and nothing on target is in flight.
    private func available(_ target: String) -> Bool { connection != nil && !busy(target) }

    // familyFree is whether the session and every session beneath it are
    // idle, background, or parked.
    private func familyFree(_ id: String) -> Bool {
        guard available(id), let session = session(id) else { return false }
        return family(session).allSatisfy { [.idle, .background, .parked].contains($0.state) }
    }

    // canUnarchive is whether the session is archived and its parent is not.
    public func canUnarchive(_ id: String) -> Bool {
        guard available(id), let session = session(id), session.archived else { return false }
        return session.parentID.flatMap { self.session($0)?.archived } != true
    }

    // canPin is whether the session is top-level, which pins and unpins.
    public func canPin(_ id: String) -> Bool {
        guard available(id), let session = session(id) else { return false }
        return session.parentID == nil
    }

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

    public var canAddWorkspace: Bool { connection != nil && !actions.values.contains(.addWorkspace) }

    private func act(_ request: Request, _ action: ListAction) {
        guard let connection else { return }
        actions[connection.send(request)] = action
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

    // addWorkspace adds the folder at path as a workspace. One added while
    // the new-session draft shows becomes the draft's workspace.
    public func addWorkspace(path: String) {
        if canAddWorkspace { act(.workspaceCreate(path: path), .addWorkspace) }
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

    // apply applies a batch read from connection. A batch from a connection
    // that is no longer the store's is ignored. The live transcript is taken
    // out while the batch's updates apply, so its rows change in place.
    func apply(_ batch: [Inbound], from connection: Connection) {
        guard self.connection === connection else { return }
        var held: (id: String, transcript: Transcript)?
        func putBack() {
            if let live = held {
                held = nil
                transcript = .live(live.id, live.transcript)
            }
        }
        for inbound in batch {
            switch inbound {
            case .update(let id, let update):
                applyToListing(id, update)
                applyToChat(id, update)
                guard id == selection else { continue }
                if held == nil, case .live(let liveID, let live) = transcript {
                    transcript = .none
                    held = (liveID, live)
                }
                held?.transcript.apply(update)
            case .reply(let id, let reply):
                putBack()
                applyReply(id, reply)
            case .event(let event):
                putBack()
                applyEvent(event)
            case .closed(let reason):
                putBack()
                disconnected(reason)
            }
        }
        putBack()
    }

    private func applyToListing(_ id: String, _ update: Update) {
        switch update {
        case .state(let state): listing?.sessions[id]?.state = state
        case .parked: listing?.sessions[id]?.state = .parked
        default: break
        }
    }

    // notify posts a notice for an approval that arrived live, unless the user
    // is looking at its session in the key window.
    private func notify(_ id: String, _ approval: Approval) {
        guard let notifier, let session = session(id), !session.archived, notified[.approval(approval.id)] == nil,
            !(selection == id && frontmost)
        else { return }
        notified[.approval(approval.id)] = id
        notifier.post(
            Notice(
                sessionID: id, key: .approval(approval.id), title: session.label,
                body: "Allow \(approval.label)? \(approval.subject)"))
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
        return !marking.values.contains(MarkRead(session: id, through: position))
    }

    // markSeen marks the selected session read, through its listed unread
    // position, when the user sees it: its transcript is live and the app is
    // in front. The transcript then shows the turn at that position, since the
    // turn's updates precede its unread event and a session/get reply includes
    // every update before it.
    private func markSeen() {
        guard frontmost, let connection, case .live(let id, _) = transcript, selection == id,
            let position = session(id)?.unread
        else { return }
        let mark = MarkRead(session: id, through: position)
        guard !marking.values.contains(mark) else { return }
        marking[connection.send(.sessionMarkRead(id, through: position))] = mark
    }

    // applyToChat ends or returns the chat's sent prompt when oxd says the
    // harness took it or dropped it.
    private func applyToChat(_ id: String, _ update: Update) {
        switch update {
        case .prompt(let input):
            chats[id]?.taken(input.messageID)
        case .promptCancelled(let messageID):
            chats[id]?.dropped(messageID, draft: &texts[id, default: ""])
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

    // failRequests fails every request in flight, as the connection that would
    // answer them is gone. The prompt in a send or creation request returns
    // to the draft; a sent prompt remains for reconciliation. An OpenRouter
    // key change returns to the state before it, and each image load waits
    // for the next connection.
    private func failRequests() {
        skillsRequest = nil
        iphoneRequest = nil
        marking.removeAll()
        if openRouterRequest != nil {
            openRouterRequest = nil
            if case .value(let key) = openRouterKey, key != key.reverted {
                openRouterKey = .value(key.reverted)
                openRouterError = "lost connection to oxd"
            }
        }
        for image in images.values {
            if case .loading? = image.load { image.load = .loading(nil) }
        }
        unsentFiles.formUnion(fileRequests.values)
        fileRequests = [:]
        for (id, var chat) in chats where chat.request != nil || !chat.answering.isEmpty {
            if chat.request != nil || chat.answering.values.contains(where: {
                if case .sending = $0 { return true }
                return false
            }) {
                chat.error = "lost connection to oxd"
            }
            switch chat.request {
            case .send(_, let prompt), .create(_, let prompt): chat.restore(prompt, to: &texts[id, default: ""])
            default: break
            }
            chat.request = nil
            chat.answering.removeAll()
            chats[id] = chat
        }
        if !actions.isEmpty {
            actions.removeAll()
            failure = "lost connection to oxd"
        }
        if case .unknown = newSession?.repository { newSession!.repository = .unknown(nil) }
    }

    // applyOpenRouterReply applies the reply to openrouter/get, or to the
    // change in flight: done settles it, and a refusal returns to the state
    // before it.
    private func applyOpenRouterReply(_ reply: Reply) {
        switch (reply, openRouterKey) {
        case (.openRouter(let set), _):
            openRouterKey = .value(set ? .present : .absent)
            openRouterError = nil
        case (.done, .value(let key)?):
            openRouterKey = .value(key.settled)
        case (.failure(let message), .value(let key)?) where key != key.reverted:
            openRouterKey = .value(key.reverted)
            openRouterError = message
        case (.failure(let message), _):
            openRouterKey = .failed(message)
        default:
            break
        }
    }

    private func applyReply(_ id: RequestID, _ reply: Reply) {
        // answers clears request when the reply is to it.
        func answers(_ request: inout RequestID?) -> Bool {
            guard request == id else { return false }
            request = nil
            return true
        }
        if answers(&catalogRequest) {
            switch reply {
            case .catalog(let new): catalog = new
            case .failure(let message): logger.error("harness/list: \(message, privacy: .public)")
            default: break
            }
            return
        }
        if let mark = marking.removeValue(forKey: id) {
            // The unread position moved by its own event. A refusal leaves
            // the session unread until the next listing or event decides
            // again.
            if case .failure(let message) = reply {
                logger.error("session/mark_read \(mark.session, privacy: .public): \(message, privacy: .public)")
            }
            return
        }
        if answers(&skillsRequest) {
            switch reply {
            case .skills(let new): skills = new
            case .failure(let message): logger.error("skill/list: \(message, privacy: .public)")
            default: break
            }
            return
        }
        if answers(&iphoneRequest) {
            switch reply {
            case .iphone(let new): iphone = .value(new)
            case .failure(let message): iphone = .failed(message)
            default: break
            }
            return
        }
        if answers(&openRouterRequest) {
            applyOpenRouterReply(reply)
            return
        }
        if let session = chats.first(where: { $0.value.request?.id == id })?.key {
            applyChatReply(session, reply)
            return
        }
        if let (session, approval) = chats.lazy.compactMap({ chat in
            chat.value.answering.first { $0.value == .sending(id) }.map { (chat.key, $0.key) }
        }).first {
            switch reply {
            case .done:
                chats[session]!.answering[approval] = .accepted
            case .failure(let message):
                chats[session]!.answering.removeValue(forKey: approval)
                chats[session]!.error = message
            default:
                break
            }
            return
        }
        if answers(&listRequest) {
            switch reply {
            case .listing(let new):
                listing = new
                // An approval that ended while the link was down sent no
                // update: its session is gone or no longer requires action.
                // A turn notice goes once its session is read on any device.
                withdrawNotices { key, session in
                    switch key {
                    case .approval: new.sessions[session]?.state != .requiresAction
                    case .turn: new.sessions[session]?.unread == nil
                    }
                }
                if let draft = newSession, new.order[draft.form.workspaceID] == nil {
                    dropNewSession()
                }
                markSeen()
            case .failure(let message): logger.error("workspace/list: \(message, privacy: .public)")
            default: break
            }
            return
        }
        if newSession?.repository == .unknown(id) {
            if case .repository(let repository) = reply {
                newSession!.repository = .known(repository)
            } else {
                // oxd could not say, as for a workspace removed meanwhile:
                // the session runs in the workspace directory.
                newSession!.repository = .known(false)
            }
            return
        }
        if let action = actions.removeValue(forKey: id) {
            switch (action, reply) {
            case (.archive(let session), .unsavedWork(let reason)):
                confirmation = .archive(session, reason: reason)
            case (.addWorkspace, .workspace(let workspaceID)):
                if var form = shownNewSession?.form {
                    form.workspaceID = workspaceID
                    editNewSession(form)
                }
            case (_, .failure(let message)), (_, .unsavedWork(let message)):
                failure = message
            default:
                break
            }
            return
        }
        if let target = fileRequests.removeValue(forKey: id) {
            applyFileReply(target, reply)
            return
        }
        // A reply for a load the selection change cleared matches no entry.
        if let image = images.values.first(where: { $0.load == .loading(id) }) {
            switch reply {
            case .image(let data): image.load = .loaded(data)
            case .failure(let message): image.load = .failed(message)
            default: break
            }
            return
        }
        guard case .loading(let session, id, _) = transcript else { return }
        switch reply {
        case .transcript(let loaded):
            transcript = .live(session, loaded)
            defer { markSeen() }
            let held = Set(loaded.approvals.map(\.id))
            if var chat = chats[session] {
                chat.drafts = chat.drafts.filter { held.contains($0.key) }
                chat.answering = chat.answering.filter { held.contains($0.key) }
                chats[session] = chat
            }
            if chats[session]?.request == nil {
                chats[session]?.reconcile(
                    queued: Set(loaded.queued.compactMap(\.messageID)), taken: loaded.taken,
                    draft: &texts[session, default: ""])
            }
        case .failure(let message): transcript = .failed(session, message)
        default: break
        }
    }

    // applyChatReply settles the session's request. A refused send returns its
    // prompt to the draft; an accepted one is held under oxd's message ID
    // until the harness takes or drops it, and is reconciled now with what the
    // live transcript shows, as a prompt_cancelled may have come first. A
    // creation settles as applyCreationReply says.
    private func applyChatReply(_ id: String, _ reply: Reply) {
        let request = chats[id]!.request
        chats[id]!.request = nil
        if case .create(_, let prompt) = request { return applyCreationReply(reply, prompt: prompt) }
        switch reply {
        case .failure(let message):
            chats[id]!.error = message
            if case .send(_, let prompt) = request { chats[id]!.restore(prompt, to: &texts[id, default: ""]) }
        case .sent(let messageID):
            if case .send(_, let prompt) = request {
                chats[id]!.sent = Sent(messageID: messageID, prompt: prompt)
                if case .live(id, let live) = transcript {
                    chats[id]!.reconcile(
                        queued: Set(live.queued.compactMap(\.messageID)), taken: live.taken, draft: &texts[id, default: ""])
                }
            }
        default:
            break
        }
    }

    private func applyEvent(_ event: Event) {
        guard listing != nil else { return }
        switch event {
        case .workspaceCreated(let workspace):
            listing!.workspaces.append(workspace)
            listing!.order[workspace.id] = []
        case .workspaceRemoved(let id):
            if newSession?.form.workspaceID == id { dropNewSession() }
            listing!.workspaces.removeAll { $0.id == id }
            for session in listing!.order.removeValue(forKey: id) ?? [] {
                listing!.sessions.removeValue(forKey: session)
            }
        case .sessionCreated(let session):
            guard listing!.order[session.workspaceID] != nil else { return }
            listing!.sessions[session.id] = session
            listing!.order[session.workspaceID]!.append(session.id)
        case .sessionLabeled(let id, let label):
            listing!.sessions[id]?.label = label
        case .sessionConfigured(let id, let settings):
            if case .live(id, var live) = transcript {
                transcript = .none
                live.settings = settings
                transcript = .live(id, live)
            }
        case .sessionDestroyed(let id):
            chats.removeValue(forKey: id)
            texts.removeValue(forKey: id)
            // A destroyed session's approvals end with no update.
            withdrawNotices { $1 == id }
            if let session = listing!.sessions.removeValue(forKey: id) {
                listing!.order[session.workspaceID]?.removeAll { $0 == id }
            }
            if selection == id { select(nil) }
        case .sessionArchived(let id, let archived):
            listing!.sessions[id]?.archived = archived
        case .sessionPinned(let id, let pinned):
            listing!.sessions[id]?.pinned = pinned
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
