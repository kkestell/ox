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

// Store owns everything the app shows, and applies oxd's lines in the order
// oxd sent them, on the main actor. A session/get reply includes every update
// oxd sent before it, so the store drops the selected session's updates while
// the reply is pending and applies those after it. A workspace/list reply
// replaces the listing whole.
@MainActor
@Observable
public final class Store {
    public private(set) var link: Link = .down(error: nil)
    public private(set) var listing: Listing?
    public private(set) var selection: String?
    public private(set) var transcript: TranscriptLoad = .none

    // listRequest is the pending workspace/list, whose reply replaces the
    // listing.
    @ObservationIgnored private var listRequest: RequestID?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private let dial: @MainActor () throws -> Int32
    @ObservationIgnored private let retryDelay: Duration

    // dial returns a connected socket to oxd. After a failed dial or a lost
    // connection, the store dials again after retryDelay.
    public init(dial: @escaping @MainActor () throws -> Int32, retryDelay: Duration) {
        self.dial = dial
        self.retryDelay = retryDelay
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
            if case .update(let id, let update) = inbound {
                applyToListing(id, update)
                guard id == selection else { continue }
                if held == nil, case .live(let liveID, let live) = transcript {
                    transcript = .none
                    held = (liveID, live)
                }
                held?.transcript.apply(update)
                continue
            }
            putBack()
            switch inbound {
            case .reply(let id, let reply):
                applyReply(id, reply)
            case .event(let event):
                applyEvent(event)
            case .closed(let reason):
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

    private func applyReply(_ id: RequestID, _ reply: Reply) {
        if id == listRequest {
            listRequest = nil
            switch reply {
            case .listing(let new): listing = new
            case .failure(let message): FileHandle.standardError.write(Data("ox: workspace/list: \(message)\n".utf8))
            case .transcript: break
            }
            return
        }
        guard case .loading(let session, id, _) = transcript else { return }
        switch reply {
        case .transcript(let loaded): transcript = .live(session, loaded)
        case .failure(let message): transcript = .failed(session, message)
        case .listing: break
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
        case .sessionDestroyed(let id):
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
