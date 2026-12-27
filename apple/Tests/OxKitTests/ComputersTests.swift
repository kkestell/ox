import Foundation
import Testing
@testable import OxKit

/// Stands in for the Keychain.
@MainActor
private final class MemoryKeeper: PairingKeeper {
    var pairings: [String: Pairing] = [:]

    init(_ pairings: [Pairing]) {
        for pairing in pairings { save(pairing) }
    }

    func load() -> [Pairing] { Array(pairings.values) }
    func save(_ pairing: Pairing) { pairings[pairing.id] = pairing }
    func remove(_ id: String) { pairings[id] = nil }
}

@MainActor
private final class Fixture {
    let keeper: MemoryKeeper
    let folder = TemporaryFolder()
    private let suite = "ComputersTests-\(UUID().uuidString)"

    init(_ pairings: Pairing...) { keeper = MemoryKeeper(pairings) }

    deinit { UserDefaults.standard.removePersistentDomain(forName: suite) }

    /// The computers as a launch of the app finds them.
    func launch() -> Computers {
        Computers(keeper: keeper, folder: folder.url, defaults: UserDefaults(suiteName: suite)!)
    }
}

/// The pairing of a computer nothing runs on. Each `number` has an ID of its own.
private func pairing(_ number: UInt8, host: String, secret: UInt8 = 0) -> Pairing {
    let (fingerprint, secret) = (Data(repeating: number, count: 32), Data(repeating: secret, count: 32))
    return Pairing(code: "ox://\(host):1?fingerprint=\(base64URL(fingerprint))&secret=\(base64URL(secret))")!
}

@MainActor
private func labels(_ computers: Computers) -> [String] { computers.all.map(\.pairing.label) }

@MainActor
@Suite struct ComputersTests {
    let work = pairing(1, host: "Work.local")
    let home = pairing(2, host: "Home.local")

    @Test func aScannedComputerIsAddedAndShownAtTheNextLaunchToo() {
        let fixture = Fixture()
        let computers = fixture.launch()
        #expect(computers.shown == nil)
        computers.pair(home)
        computers.pair(work)
        #expect(labels(computers) == ["Home", "Work"])
        #expect(computers.shown?.id == work.id)
        #expect(fixture.launch().shown?.id == work.id)
        computers.show(home.id)
        #expect(fixture.launch().shown?.id == home.id)
    }

    @Test func scanningAComputerAgainUpdatesItAndKeepsItsName() {
        let fixture = Fixture(work, home)
        let computers = fixture.launch()
        computers.change(work.named("Office"))
        computers.pair(pairing(1, host: "10.0.0.5"), replacing: home.id)
        #expect(labels(computers) == ["Home", "Office"], "a known computer's code replaces no other")
        #expect(computers.shown?.pairing.host == "10.0.0.5")
        #expect(fixture.keeper.pairings[work.id]?.host == "10.0.0.5")
    }

    @Test func aNewCodeTakesThePlaceOfTheOneItReplaces() {
        let fixture = Fixture(work.named("Office"), home)
        let computers = fixture.launch()
        let new = pairing(3, host: "Work.local")
        computers.pair(new, replacing: work.id)
        #expect(labels(computers) == ["Home", "Office"])
        #expect(computers.shown?.id == new.id)
        #expect(Set(fixture.keeper.pairings.keys) == [home.id, new.id])
    }

    @Test func renamingAComputerKeepsWhatItShows() throws {
        let computers = Fixture(work).launch()
        let store = try #require(computers.shown).store
        computers.change(work.named(" Office "))
        #expect(labels(computers) == ["Office"])
        #expect(computers.shown?.store === store)
        computers.change(work.named(" "))
        #expect(labels(computers) == ["Work"])
    }

    @Test func theComputerShownAfterARemovalStaysShown() {
        let computers = Fixture(work, home, pairing(3, host: "Attic.local")).launch()
        computers.show(work.id)
        computers.remove(work.id)
        #expect(computers.shown?.pairing.label == "Attic")
        computers.change(pairing(3, host: "Attic.local").named("Loft"))
        #expect(labels(computers) == ["Home", "Loft"])
        #expect(computers.shown?.pairing.label == "Loft")
        computers.remove(home.id)
        computers.remove(computers.all[0].id)
        #expect(computers.shown == nil)
    }

    @Test func eachComputerHasItsOwnDraftsUntilItIsRemoved() throws {
        let fixture = Fixture(work, home)
        let computers = fixture.launch()
        computers.show(work.id)
        try #require(computers.shown).store.setDraft("1", "For work")
        computers.show(home.id)
        let store = try #require(computers.shown).store
        #expect(store.draft("1") == "")
        store.setDraft("1", "For home")

        let moved = try #require(home.moved(host: "10.0.0.6", port: "2"))
        computers.change(moved)
        #expect(computers.shown?.store.draft("1") == "For home", "moving a computer keeps its drafts")
        computers.remove(home.id)
        #expect(computers.shown?.id == work.id)
        #expect(computers.shown?.store.draft("1") == "For work")
        #expect(Set(fixture.keeper.pairings.keys) == [work.id])
        computers.pair(home)
        #expect(computers.shown?.store.draft("1") == "")
    }

    @Test(.timeLimit(.minutes(1))) func onlyTheShownComputerIsConnected() async throws {
        let listener = try await PairedListener()
        let other = pairing(2, host: "127.0.0.1")
        let computers = Fixture(listener.pairing, other).launch()
        computers.show(listener.pairing.id)
        let store = try #require(computers.shown).store
        computers.presence = .active
        _ = try await listener.accept()
        try await waitUntil { isUp(store) }
        #expect(store.frontmost)

        computers.show(other.id)
        #expect(!isUp(store))
        #expect(!store.frontmost)
        computers.show(listener.pairing.id)
        #expect(computers.shown?.store === store, "a computer comes back as it was left")
        _ = try await listener.accept()
        try await waitUntil { isUp(store) }
        computers.presence = .inactive
        #expect(isUp(store))
        #expect(!store.frontmost)
        computers.presence = .background
        #expect(!isUp(store))
    }
}

@MainActor
private func isUp(_ store: Store) -> Bool {
    if case .up = store.link { true } else { false }
}
