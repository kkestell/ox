import Foundation
import Observation

// Link is the store's connection to oxd: down with the last dial's error, or
// up.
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
}

// SettingMenu is one of a session's settings as a menu: its choices, the
// current one, and whether it can change now. A current value the catalog no
// longer offers is one of the choices.
public struct SettingMenu: Sendable, Equatable {
    public enum Field: Sendable, Equatable {
        case model, effort, permissionMode

        public func patch(_ value: String) -> SettingsPatch {
            switch self {
            case .model: .model(value)
            case .effort: .effort(value)
            case .permissionMode: .permissionMode(value)
            }
        }
    }

    public let field: Field
    public let title: String
    public let choices: [Option]
    public let current: String
    // pending is whether a change to this setting is in flight.
    public let pending: Bool
    public let enabled: Bool
}

// Notice is a notification: a session waits on an approval.
public struct Notice: Sendable, Equatable {
    public let sessionID: String
    public let approvalID: String
    public let title: String
    public let body: String
}

// Notifier shows a Notice outside the app, and takes it back.
@MainActor
public protocol Notifier {
    func post(_ notice: Notice)
    func withdraw(approvalID: String)
}

// Store owns everything the app shows, and applies oxd's lines in the order
// oxd sent them, on the main actor. A session/get reply includes every update
// oxd sent before it, so the store drops the selected session's updates while
// the reply is pending and applies those after it. A workspace/list reply
// replaces the listing whole, and a harness/list reply the catalog. Each
// session has one chat holding its unsent text and its one request in flight;
// the store sends only on the user's say.
@MainActor
@Observable
public final class Store {
    public private(set) var link: Link = .down(error: nil)
    public private(set) var listing: Listing?
    public private(set) var selection: String?
    public private(set) var transcript: TranscriptLoad = .none
    public private(set) var catalog: Catalog?
    // collapsed are the sessions whose children the sidebar hides.
    public private(set) var collapsed: Set<String> = []
    // chats is each session's chat, from the user's first action on it.
    public private(set) var chats: [String: Chat] = [:]
    // frontmost is whether the app is the active application, which the app
    // reports. An approval for the session the user is looking at in the
    // frontmost app posts no notice.
    public var frontmost = false

    // listRequest is the pending workspace/list, whose reply replaces the
    // listing.
    @ObservationIgnored private var listRequest: RequestID?
    @ObservationIgnored private var catalogRequest: RequestID?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private let dial: @MainActor () throws -> Int32
    @ObservationIgnored private let retryDelay: Duration
    @ObservationIgnored private let notifier: Notifier?
    // notified holds each approval with a notice posted and not yet
    // withdrawn, and its session.
    @ObservationIgnored private var notified: [String: String] = [:]

    // dial returns a connected socket to oxd. After a failed dial or a lost
    // connection, the store dials again after retryDelay.
    public init(dial: @escaping @MainActor () throws -> Int32, retryDelay: Duration, notifier: Notifier? = nil) {
        self.dial = dial
        self.retryDelay = retryDelay
        self.notifier = notifier
    }

    // start dials oxd, and on success loads the listing and the selected
    // session's transcript.
    public func start() {
        retry?.cancel()
        retry = nil
        let fd: Int32
        do {
            fd = try dial()
        } catch {
            link = .down(error: "\(error)")
            scheduleRetry()
            return
        }
        let connection = Connection(fd: fd)
        link = .up(connection)
        connection.start { [weak self] batch in
            // The main queue is FIFO, so batches apply in the order read.
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self?.apply(batch, from: connection) }
            }
        }
        listRequest = connection.send(.workspaceList)
        catalogRequest = connection.send(.harnessList)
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

    // select selects a session, or none, and loads its transcript.
    public func select(_ id: String?) {
        guard id != selection else { return }
        selection = id
        guard let id else {
            transcript = .none
            return
        }
        var request: RequestID?
        if case .up(let connection) = link { request = connection.send(.sessionGet(id)) }
        transcript = .loading(id, request: request, previous: nil)
    }

    public func toggleCollapsed(_ id: String) {
        if collapsed.remove(id) == nil { collapsed.insert(id) }
    }

    // sidebarNeighbor is the shown session beside the selection, or the first
    // or last shown one when the selection is not shown.
    private func sidebarNeighbor(forward: Bool) -> String? {
        guard let listing else { return nil }
        let order = sidebarOrder(listing, collapsed: collapsed)
        guard let at = selection.flatMap({ order.firstIndex(of: $0) }) else {
            return forward ? order.first : order.last
        }
        let next = forward ? at + 1 : at - 1
        return order.indices.contains(next) ? order[next] : nil
    }

    public var canSelectNext: Bool { sidebarNeighbor(forward: true).map { $0 != selection } ?? false }
    public var canSelectPrevious: Bool { sidebarNeighbor(forward: false).map { $0 != selection } ?? false }
    public func selectNext() { if let id = sidebarNeighbor(forward: true) { select(id) } }
    public func selectPrevious() { if let id = sidebarNeighbor(forward: false) { select(id) } }

    // chat is the session's chat.
    public func chat(_ id: String) -> Chat { chats[id] ?? Chat() }

    // setDraft changes the session's unsent text.
    public func setDraft(_ id: String, _ text: String) {
        chats[id, default: Chat()].draft = text
    }

    private func session(_ id: String) -> Session? { listing?.sessions[id] }

    // free is whether the link is up, the session's transcript is live, the
    // session is not archived, and no request of the session's is in flight.
    private func free(_ id: String) -> Bool {
        guard case .up = link, case .live(id, _) = transcript, let session = session(id), !session.archived else {
            return false
        }
        return chat(id).request == nil
    }

    // canSend is whether a prompt can go: nothing is in flight and the harness
    // has taken every input before it.
    public func canSend(_ id: String) -> Bool {
        guard free(id), case .live(_, let live) = transcript else { return false }
        return live.queued.isEmpty && chat(id).sendable
    }

    // canStop is whether the session works and nothing is in flight.
    public func canStop(_ id: String) -> Bool {
        free(id) && isWorking(id)
    }

    // isWorking is whether the session runs a turn or waits on an approval.
    public func isWorking(_ id: String) -> Bool {
        session(id)?.state == .running || session(id)?.state == .requiresAction
    }

    // canConfigure is whether a setting can change: oxd refuses one while a
    // turn runs.
    public func canConfigure(_ id: String) -> Bool {
        guard free(id), let state = session(id)?.state else { return false }
        return state == .idle || state == .background || state == .parked
    }

    // settings are the settings the session shows: oxd's, with the change in
    // flight laid over them.
    public func settings(_ id: String) -> Settings? {
        guard case .live(id, let live) = transcript else { return nil }
        return chat(id).pending?.applied(to: live.settings) ?? live.settings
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
            _ field: SettingMenu.Field, _ title: String, _ choices: [Option], _ current: String, _ key: String,
            _ enabled: Bool
        ) -> SettingMenu {
            let shown = current.isEmpty || choices.contains { $0.id == current }
                ? choices : choices + [Option(id: current, name: current)]
            return SettingMenu(
                field: field, title: title, choices: shown, current: current, pending: pending == key,
                enabled: enabled)
        }
        return [
            menu(.model, "Model", models.map { Option(id: $0.id, name: $0.name) }, settings.model, "model", enabled),
            menu(.effort, "Effort", efforts, settings.effort, "effort", enabled && efforts.count >= 2),
            menu(
                .permissionMode, "Permission Mode", catalog.permissionModes, settings.permissionMode,
                "permission_mode", enabled),
        ]
    }

    // send takes the draft out of the composer and sends it as a prompt.
    public func send(_ id: String) {
        guard canSend(id), case .up(let connection) = link else { return }
        let prompt = chats[id]!.take()
        let request = connection.send(.sessionSend(id, messageID: prompt.id, text: prompt.text))
        chats[id]!.request = .send(request)
        chats[id]!.error = nil
    }

    // configure changes one setting of the session.
    public func configure(_ id: String, _ patch: SettingsPatch) {
        guard canConfigure(id), case .up(let connection) = link else { return }
        chats[id, default: Chat()].request = .configure(connection.send(.sessionConfigure(id, patch)), patch)
        chats[id]!.error = nil
    }

    // interrupt asks the session to stop its turn.
    public func interrupt(_ id: String) {
        guard canStop(id), case .up(let connection) = link else { return }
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

    // draft is the approval's unsent answer, empty until the user changes it.
    public func draft(_ id: String, _ approval: Approval) -> ApprovalDraft {
        chats[id]?.drafts[approval.id] ?? ApprovalDraft(for: approval)
    }

    public func setDraft(_ id: String, _ approval: Approval, _ draft: ApprovalDraft) {
        chats[id, default: Chat()].drafts[approval.id] = draft
    }

    // canAnswer is whether the link is up and the approval waits.
    public func canAnswer(_ id: String, _ approval: Approval) -> Bool {
        guard case .up = link else { return false }
        return waiting(id).contains { $0.id == approval.id }
    }

    // answer sends the user's answer to an approval. The approval leaves the
    // list until oxd replies, and returns with its draft if oxd refuses.
    public func answer(_ id: String, _ approval: Approval, _ response: ApprovalResponse) {
        guard canAnswer(id, approval), case .up(let connection) = link else { return }
        chats[id, default: Chat()].answering[approval.id] = connection.send(
            .sessionApprove(id, requestID: approval.id, response))
        chats[id]!.error = nil
    }

    // front is the session's top approval card.
    public func front(_ id: String) -> Approval? { waiting(id).first }

    // canAllow is whether the approval can be allowed: it is a permission
    // card, not a form, and no reply is typed.
    public func canAllow(_ id: String, _ approval: Approval) -> Bool {
        guard canAnswer(id, approval), approval.questions == nil else { return false }
        if case .card(let card) = draft(id, approval) { return !card.replied }
        return true
    }

    // canDeny is whether the approval can be denied, or for a form, declined.
    public func canDeny(_ id: String, _ approval: Approval) -> Bool { canAnswer(id, approval) }

    public func allow(_ id: String, _ approval: Approval) {
        guard canAllow(id, approval) else { return }
        answer(id, approval, cardDraft(id, approval).response(.allow, input: approval.input))
    }

    // deny denies with the typed reply, or declines a form.
    public func deny(_ id: String, _ approval: Approval) {
        guard canDeny(id, approval) else { return }
        answer(
            id, approval,
            approval.questions == nil
                ? cardDraft(id, approval).response(.deny, input: approval.input) : FormDraft.decline)
    }

    private func cardDraft(_ id: String, _ approval: Approval) -> CardDraft {
        if case .card(let card) = draft(id, approval) { card } else { CardDraft() }
    }

    private func scheduleRetry() {
        let delay = retryDelay
        retry = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.start()
        }
    }

    // apply applies a batch read from connection. A batch from a connection
    // that is no longer the store's is ignored. The live transcript is taken
    // out while the batch's updates apply, so its rows change in place.
    func apply(_ batch: [Inbound], from connection: Connection) {
        guard case .up(let current) = link, current === connection else { return }
        var held: (id: String, transcript: Transcript)?
        func putBack() {
            if let live = held {
                held = nil
                transcript = .live(live.id, live.transcript)
            }
        }
        for inbound in batch {
            if case .update(let id, let update, let time) = inbound {
                applyToListing(id, update)
                applyToChat(id, update)
                guard id == selection else { continue }
                if held == nil, case .live(let liveID, let live) = transcript {
                    transcript = .none
                    held = (liveID, live)
                }
                held?.transcript.apply(update, at: time)
                continue
            }
            putBack()
            switch inbound {
            case .reply(let id, let reply):
                applyReply(id, reply)
            case .event(let event):
                applyEvent(event)
            case .closed(let reason):
                failRequests()
                link = .down(error: reason)
                scheduleRetry()
            case .update:
                break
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
    // is looking at its session in the frontmost app.
    private func notify(_ id: String, _ approval: Approval) {
        guard let notifier, let session = session(id), !session.archived, notified[approval.id] == nil,
            !(selection == id && frontmost)
        else { return }
        notified[approval.id] = id
        notifier.post(
            Notice(
                sessionID: id, approvalID: approval.id, title: session.label,
                body: "Allow \(approval.label)? \(approval.subject)"))
    }

    // applyToChat ends or returns the chat's outgoing prompt when oxd says the
    // harness took it or dropped it.
    private func applyToChat(_ id: String, _ update: Update) {
        switch update {
        case .prompt(let input):
            if chats[id]?.outgoing?.id == input.messageID { chats[id]!.outgoing = nil }
        case .promptCancelled(let messageID):
            if chats[id]?.outgoing?.id == messageID { chats[id]!.restore() }
        case .approval(let approval):
            notify(id, approval)
        case .approvalEnded(let approvalID):
            chats[id]?.drafts.removeValue(forKey: approvalID)
            chats[id]?.answering.removeValue(forKey: approvalID)
            if notified.removeValue(forKey: approvalID) != nil { notifier?.withdraw(approvalID: approvalID) }
        default:
            break
        }
    }

    // failRequests fails every request in flight, as the connection that would
    // answer them is gone. A send's prompt returns to the draft.
    private func failRequests() {
        for id in chats.keys { chats[id]!.answering.removeAll() }
        for (id, chat) in chats where chat.request != nil {
            if case .send = chat.request { chats[id]!.restore() }
            chats[id]!.request = nil
            chats[id]!.error = "lost connection to oxd"
        }
    }

    private func applyReply(_ id: RequestID, _ reply: Reply) {
        if id == catalogRequest {
            catalogRequest = nil
            switch reply {
            case .catalog(let new): catalog = new
            case .failure(let message): FileHandle.standardError.write(Data("ox: harness/list: \(message)\n".utf8))
            default: break
            }
            return
        }
        if let session = chats.first(where: { $0.value.request?.id == id })?.key {
            applyChatReply(session, reply)
            return
        }
        if let (session, approval) = chats.lazy.compactMap({ chat in
            chat.value.answering.first { $0.value == id }.map { (chat.key, $0.key) }
        }).first {
            // A success stays in answering until the approval ends.
            if case .failure(let message) = reply {
                chats[session]!.answering.removeValue(forKey: approval)
                chats[session]!.error = message
            }
            return
        }
        if id == listRequest {
            listRequest = nil
            switch reply {
            case .listing(let new): listing = new
            case .failure(let message): FileHandle.standardError.write(Data("ox: workspace/list: \(message)\n".utf8))
            default: break
            }
            return
        }
        guard case .loading(let session, id, _) = transcript else { return }
        switch reply {
        case .transcript(let loaded):
            transcript = .live(session, loaded)
            let held = Set(loaded.approvals.map(\.id))
            if var chat = chats[session] {
                chat.drafts = chat.drafts.filter { held.contains($0.key) }
                chat.answering = chat.answering.filter { held.contains($0.key) }
                chats[session] = chat
            }
            if chats[session]?.request == nil {
                chats[session]?.reconcile(queued: Set(loaded.queued.compactMap(\.messageID)), taken: loaded.taken)
            }
        case .failure(let message): transcript = .failed(session, message)
        default: break
        }
    }

    // applyChatReply settles the session's request. A refused send returns its
    // prompt to the draft; an accepted one stays pending until the harness
    // takes it, and is reconciled now with what the live transcript shows, as
    // a prompt_cancelled may have come first.
    private func applyChatReply(_ id: String, _ reply: Reply) {
        let request = chats[id]!.request
        chats[id]!.request = nil
        switch reply {
        case .failure(let message):
            chats[id]!.error = message
            if case .send = request { chats[id]!.restore() }
        case .done:
            if case .send = request, case .live(id, let live) = transcript {
                chats[id]!.reconcile(queued: Set(live.queued.compactMap(\.messageID)), taken: live.taken)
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
            // A destroyed session's approvals end with no update.
            for (approval, session) in notified where session == id {
                notified.removeValue(forKey: approval)
                notifier?.withdraw(approvalID: approval)
            }
            if let session = listing!.sessions.removeValue(forKey: id) {
                listing!.order[session.workspaceID]?.removeAll { $0 == id }
            }
            if selection == id { select(nil) }
        case .sessionArchived(let id, let archived):
            listing!.sessions[id]?.archived = archived
        case .sessionPinned(let id, let pinned):
            listing!.sessions[id]?.pinned = pinned
        }
    }
}

// waitUntil returns once condition holds, checking it each time the
// observable state it reads changes.
@MainActor
public func waitUntil(_ condition: @escaping @MainActor () -> Bool) async {
    while !condition() {
        await withCheckedContinuation { (resume: CheckedContinuation<Void, Never>) in
            withObservationTracking { _ = condition() } onChange: { resume.resume() }
        }
    }
}
