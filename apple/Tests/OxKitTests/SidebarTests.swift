import Foundation
import Testing
@testable import OxKit

private func session(
    _ id: String, parent: String? = nil, pinned: Bool = false, archived: Bool = false, createdAt: Date = .now
) -> Session {
    Session(
        id: id, workspaceID: "w", label: id, directory: "/w", state: .idle, parentID: parent, archived: archived,
        pinned: pinned, harness: "claude", createdAt: createdAt)
}

// ids lays a tree out as "id(children)" strings.
private func ids(_ nodes: [SessionNode]) -> [String] {
    nodes.map { node in
        node.children.map { "\(node.id)(\(ids($0).joined(separator: " ")))" } ?? node.id
    }
}

@Suite struct SidebarTests {
    @Test func listingFixture() throws {
        guard case .reply(_, .listing(let listing))? = try decodeLine(
            Data(try fixture("list.jsonl")[0].utf8), kinds: { _ in .workspaceList })
        else {
            Issue.record("no listing")
            return
        }
        let created = try #require(listing.sessions["C4wYpLfLEVk"]?.createdAt)
        #expect(abs(created.timeIntervalSince1970 - 1_796_089_617.028) < 0.001)
        let tree = sidebarTree(listing, workspace: listing.workspaces[0].id, hidden: [])
        #expect(ids(tree) == ["C4wYpLfLEVk", "iEc9box6muF(Pse3KU84w58(Y18hoPbASeo))", "Tg1qhqfJq47"])
    }

    @Test func order() {
        let listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [
            session("a"),
            session("p1", pinned: true),
            session("b"),
            session("a1", parent: "a"),
            session("a2", parent: "a"),
            session("a1x", parent: "a1"),
            session("p2", pinned: true),
            session("old", archived: true),
            session("old1", parent: "old", archived: true),
            session("a1y", parent: "a1"),
        ])
        #expect(ids(sidebarTree(listing, workspace: "w", hidden: [])) == ["p2", "p1", "b", "a(a1(a1x a1y) a2)", "old(old1)"])
    }

    @Test func followsOxdOrderNotCreationTime() {
        // A session appended after the others is the newest, whatever its
        // created_at, as session/created appends it.
        var listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [session("a"), session("b")])
        listing.sessions["z"] = session("z")
        listing.order["w"]!.append("z")
        #expect(ids(sidebarTree(listing, workspace: "w", hidden: [])) == ["z", "b", "a"])
    }

    @Test func orderIsTopToBottomWithoutCollapsedChildren() {
        var listing = Listing(workspaces: [Workspace(id: "w", path: "/w"), Workspace(id: "v", path: "/v")], sessions: [
            session("a"), session("p", pinned: true), session("a1", parent: "a"), session("a1x", parent: "a1"),
            session("old", archived: true),
        ])
        listing.sessions["v1"] = Session(
            id: "v1", workspaceID: "v", label: "v1", directory: "/v", state: .idle, parentID: nil, archived: false,
            pinned: false, harness: "claude")
        listing.order["v"] = ["v1"]
        #expect(sidebarOrder(listing, collapsed: [], openOlder: [], hidden: []) == ["v1", "p", "a", "a1", "a1x", "old"])
        #expect(sidebarOrder(listing, collapsed: ["a1"], openOlder: [], hidden: []) == ["v1", "p", "a", "a1", "old"])
        #expect(sidebarOrder(listing, collapsed: ["a"], openOlder: [], hidden: []) == ["v1", "p", "a", "old"])
    }

    @Test func archivedSessionsListBelowTheRest() {
        let listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [
            session("a"),
            session("old", archived: true),
            session("old1", parent: "old", archived: true),
            session("b"),
            session("b1", parent: "b", archived: true),
            session("kept", pinned: true, archived: true),
            session("c"),
        ])
        #expect(ids(sidebarTree(listing, workspace: "w", hidden: [])) == ["c", "b(b1)", "a", "kept", "old(old1)"])
        #expect(sidebarOrder(listing, collapsed: [], openOlder: [], hidden: []) == ["c", "b", "b1", "a", "kept", "old", "old1"])
    }

    @Test func hiddenSessionsAndWorkspacesAreLeftOut() {
        var listing = Listing(workspaces: [Workspace(id: "w", path: "/w"), Workspace(id: "v", path: "/v")], sessions: [
            session("a"), session("b"), session("b1", parent: "b"),
        ])
        listing.sessions["v1"] = Session(
            id: "v1", workspaceID: "v", label: "v1", directory: "/v", state: .idle, harness: "claude")
        listing.order["v"] = ["v1"]
        #expect(ids(sidebarTree(listing, workspace: "w", hidden: ["a"])) == ["b(b1)"])
        #expect(sidebarOrder(listing, collapsed: [], openOlder: [], hidden: ["b1", "v"]) == ["b", "a"])
    }

    @Test func everyWorkspaceListsByName() {
        var listing = Listing(
            workspaces: [
                Workspace(id: "w", path: "/src/w"), Workspace(id: "Beta", path: "/src/Beta"),
                Workspace(id: "alpha", path: "/src/alpha"), Workspace(id: "old", path: "/src/old"),
                Workspace(id: "gone", path: "/src/gone"), Workspace(id: "a10", path: "/src/a10"),
                Workspace(id: "a9", path: "/src/a9"),
            ],
            sessions: [session("a")])
        listing.sessions["o"] = Session(
            id: "o", workspaceID: "old", label: "o", directory: "/src/old", state: .idle, archived: true,
            harness: "claude")
        listing.order["old"] = ["o"]
        let laid = sidebar(listing, hidden: ["gone"])
        #expect(laid.map(\.id) == ["a9", "a10", "alpha", "Beta", "old", "w"])
        #expect(laid.map { ids($0.sessions) } == [[], [], [], [], ["o"], ["a"]])
    }

    @Test func unpinnedSessionsOlderThanADayGroupAtTheEnd() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let day: TimeInterval = 24 * 60 * 60
        let old = now.addingTimeInterval(-day - 1)
        let listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [
            session("stale", createdAt: old),
            session("stale1", parent: "stale", createdAt: old),
            session("keep", pinned: true, createdAt: old),
            session("gone", archived: true, createdAt: old),
            session("edge", createdAt: now.addingTimeInterval(-day)),
            session("fresh", createdAt: now),
            session("put", archived: true, createdAt: now),
        ])
        let laid = sidebar(listing, hidden: [], now: now)
        #expect(laid.map { ids($0.sessions) } == [["keep", "fresh", "edge", "put"]])
        #expect(laid.map { ids($0.older) } == [["stale(stale1)", "gone"]])
    }

    @Test func orderSkipsAClosedOlderGroup() {
        let old = Date.now.addingTimeInterval(-2 * 24 * 60 * 60)
        let listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [
            session("stale", createdAt: old), session("stale1", parent: "stale", createdAt: old), session("fresh"),
        ])
        #expect(sidebarOrder(listing, collapsed: [], openOlder: [], hidden: []) == ["fresh"])
        #expect(sidebarOrder(listing, collapsed: [], openOlder: ["w"], hidden: []) == ["fresh", "stale", "stale1"])
        #expect(sidebarOrder(listing, collapsed: ["stale"], openOlder: ["w"], hidden: []) == ["fresh", "stale"])
    }
}
