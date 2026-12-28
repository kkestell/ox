import Foundation
import Observation
import os

private let logger = Logger(subsystem: "com.kkestell.ox", category: "pairing")

/// Keeps pairings across launches, one for each `Pairing.id`.
@MainActor
public protocol PairingKeeper {
    func load() -> [Pairing]
    /// Adds `pairing`, or replaces the one with its ID.
    func save(_ pairing: Pairing)
    func remove(_ id: String)
}

/// A computer this device is paired with, and all the app shows of the `oxd` there.
public struct Computer: Identifiable {
    public fileprivate(set) var pairing: Pairing
    public let store: Store
    public var id: String { pairing.id }
}

/// The computers this device is paired with, and which of them the app shows. Only the shown one is
/// connected.
@MainActor
@Observable
public final class Computers {
    /// How much of the app the user sees.
    public enum Presence {
        case active, inactive, background
    }

    /// By label.
    public private(set) var all: [Computer] = []
    private var shownID: String?
    public var presence = Presence.background {
        didSet { connect() }
    }
    @ObservationIgnored private let keeper: any PairingKeeper
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let defaults: UserDefaults
    private static let shownKey = "shownComputer"

    /// `folder` has what the app keeps for each computer, and `defaults` which one it showed last.
    public init(keeper: any PairingKeeper, folder: URL, defaults: UserDefaults) {
        self.keeper = keeper
        self.folder = folder
        self.defaults = defaults
        shownID = defaults.string(forKey: Self.shownKey)
        all = keeper.load().map(computer)
        sort()
        if shown == nil { shownID = all.first?.id }
    }

    /// The computer the app shows, nil only when there is none.
    public var shown: Computer? { all.first { $0.id == shownID } }

    public func show(_ id: String) {
        shownID = id
        defaults.set(id, forKey: Self.shownKey)
        connect()
    }

    /// Adds the computer whose code was scanned, or updates it if it is here already, and shows it.
    /// A new one takes the place and the name of the computer with the ID `replaced`, if given.
    public func pair(_ scanned: Pairing, replacing replaced: String? = nil) {
        let known = all.first { $0.id == scanned.id }
        let old = known == nil ? all.first { $0.id == replaced } : nil
        keep(scanned.named((known ?? old)?.pairing.name ?? ""))
        if let old {
            old.store.suspend()
            keeper.remove(old.id)
            all.removeAll { $0.id == old.id }
        }
        show(scanned.id)
    }

    /// Changes the name or address of a computer to those in `pairing`.
    public func change(_ pairing: Pairing) {
        keep(pairing)
        connect()
    }

    /// Forgets a computer and what is unsent for it.
    public func remove(_ id: String) {
        guard let removed = all.first(where: { $0.id == id }) else { return }
        // Suspending can save drafts, so the folder goes after.
        removed.store.suspend()
        keeper.remove(id)
        all.removeAll { $0.id == id }
        do {
            try FileManager.default.removeItem(at: folder(of: id))
        } catch CocoaError.fileNoSuchFile {
        } catch {
            logger.error("remove a computer's drafts: \(error, privacy: .public)")
        }
        if let next = shown ?? all.first { show(next.id) }
    }

    private func keep(_ pairing: Pairing) {
        keeper.save(pairing)
        if let i = all.firstIndex(where: { $0.id == pairing.id }) {
            if all[i].pairing.named("") == pairing.named("") {
                all[i].pairing = pairing
            } else {
                // A store dials one address for good. The next one reads the drafts this one saved.
                all[i].store.suspend()
                all[i] = computer(pairing)
            }
        } else {
            all.append(computer(pairing))
        }
        sort()
    }

    /// Connects the shown computer while the app is active, and disconnects the others.
    private func connect() {
        let shown = shown?.id
        for computer in all {
            computer.store.frontmost = computer.id == shown && presence == .active
            if computer.id != shown || presence == .background {
                computer.store.suspend()
            } else if presence == .active {
                computer.store.start()
            }
        }
    }

    private func computer(_ pairing: Pairing) -> Computer {
        Computer(pairing: pairing, store: Store(pairing: pairing, retryDelay: .seconds(1), folder: folder(of: pairing.id)))
    }

    private func folder(of id: String) -> URL { folder.appending(path: id) }

    private func sort() {
        all.sort { $0.pairing.label.localizedStandardCompare($1.pairing.label) == .orderedAscending }
    }
}
