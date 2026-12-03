import Foundation
import Testing
@testable import OxKit

private func session(_ id: String, parent: String? = nil, pinned: Bool = false, archived: Bool = false) -> Session {
    Session(
        id: id, workspaceID: "w", label: id, directory: "/w", state: .idle, parentID: parent, archived: archived,
        pinned: pinned, harness: "claude")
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
        let tree = sidebarTree(listing, workspace: listing.workspaces[0].id, showArchived: false, hidden: [])
        #expect(ids(tree) == ["C4wYpLfLEVk", "iEc9box6muF(Pse3KU84w58(Y18hoPbASeo))"])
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
        #expect(ids(sidebarTree(listing, workspace: "w", showArchived: false, hidden: [])) == ["p2", "p1", "b", "a(a1(a1x a1y) a2)"])
    }

    @Test func followsOxdOrderNotCreationTime() {
        // A session appended after the others is the newest, whatever its
        // created_at, as session/created appends it.
        var listing = Listing(workspaces: [Workspace(id: "w", path: "/w")], sessions: [session("a"), session("b")])
        listing.sessions["z"] = session("z")
        listing.order["w"]!.append("z")
        #expect(ids(sidebarTree(listing, workspace: "w", showArchived: false, hidden: [])) == ["z", "b", "a"])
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
        #expect(sidebarOrder(listing, collapsed: [], showArchived: [], hidden: []) == ["v1", "p", "a", "a1", "a1x"])
        #expect(sidebarOrder(listing, collapsed: ["a1"], showArchived: [], hidden: []) == ["v1", "p", "a", "a1"])
        #expect(sidebarOrder(listing, collapsed: ["a"], showArchived: [], hidden: []) == ["v1", "p", "a"])
    }

    @Test func shownArchivedSessionsTakeTheirPlace() {
        let listing = Listing(workspaces: [Workspace(id: "w", path: "/w"), Workspace(id: "v", path: "/v")], sessions: [
            session("a"),
            session("old", archived: true),
            session("old1", parent: "old", archived: true),
            session("b"),
            session("b1", parent: "b", archived: true),
        ])
        #expect(ids(sidebarTree(listing, workspace: "w", showArchived: true, hidden: [])) == ["b(b1)", "old(old1)", "a"])
        #expect(sidebarOrder(listing, collapsed: [], showArchived: ["w"], hidden: []) == ["b", "b1", "old", "old1", "a"])
        #expect(sidebarOrder(listing, collapsed: [], showArchived: ["v"], hidden: []) == ["b", "a"])
    }

    @Test func hiddenSessionsAndWorkspacesAreLeftOut() {
        var listing = Listing(workspaces: [Workspace(id: "w", path: "/w"), Workspace(id: "v", path: "/v")], sessions: [
            session("a"), session("b"), session("b1", parent: "b"),
        ])
        listing.sessions["v1"] = Session(
            id: "v1", workspaceID: "v", label: "v1", directory: "/v", state: .idle, harness: "claude")
        listing.order["v"] = ["v1"]
        #expect(ids(sidebarTree(listing, workspace: "w", showArchived: false, hidden: ["a"])) == ["b(b1)"])
        #expect(sidebarOrder(listing, collapsed: [], showArchived: [], hidden: ["b1", "v"]) == ["b", "a"])
    }

    @Test func workspacesWithSessionsComeFirstAndEachPartIsByName() {
        let listing = Listing(
            workspaces: [
                Workspace(id: "w", path: "/src/w"), Workspace(id: "Beta", path: "/src/Beta"),
                Workspace(id: "alpha", path: "/src/alpha"), Workspace(id: "old", path: "/src/old"),
                Workspace(id: "gone", path: "/src/gone"), Workspace(id: "a10", path: "/src/a10"),
                Workspace(id: "a9", path: "/src/a9"),
            ],
            sessions: [session("a")])
        var archived = listing
        archived.sessions["o"] = Session(
            id: "o", workspaceID: "old", label: "o", directory: "/src/old", state: .idle, archived: true,
            harness: "claude")
        archived.order["old"] = ["o"]
        let laid = sidebar(archived, showArchived: [], hidden: ["gone"])
        #expect(laid.sections.map(\.id) == ["w"])
        #expect(laid.empty.map(\.id) == ["a9", "a10", "alpha", "Beta", "old"])
        let shown = sidebar(archived, showArchived: ["old"], hidden: [])
        #expect(shown.sections.map(\.id) == ["old", "w"])
        #expect(shown.empty.map(\.id) == ["a9", "a10", "alpha", "Beta", "gone"])
    }
}
