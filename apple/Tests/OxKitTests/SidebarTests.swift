import Foundation
import Testing
@testable import OxKit

private func session(
    _ id: String, _ state: SessionState = .idle, in workspace: String = "w", parent: String? = nil,
    pinned: Bool = false, archived: Bool = false
) -> Session {
    Session(
        id: id, workspaceID: workspace, label: id, directory: "/\(workspace)", state: state, parentID: parent,
        archived: archived, pinned: pinned, harness: "claude")
}

// tree lays sessions out as "id(children)" strings.
private func tree(_ nodes: [SessionNode]) -> [String] {
    nodes.map { $0.children.isEmpty ? $0.id : "\($0.id)(\(tree($0.children).joined(separator: " ")))" }
}

// ids lays each workspace's sessions out as trees.
private func ids(_ entries: [WorkspaceSessions]) -> [[String]] {
    entries.map { tree($0.sessions) }
}

// listing lists sessions in two workspaces, w and v, in the order given.
private func listing(_ sessions: [Session]) -> Listing {
    var listing = Listing(workspaces: [Workspace(id: "w", path: "/w"), Workspace(id: "v", path: "/v")], sessions: [])
    for session in sessions {
        listing.sessions[session.id] = session
        listing.order[session.workspaceID, default: []].append(session.id)
    }
    return listing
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
        let groups = sessionGroups(listing, hidden: [])
        #expect(tree(groups.active) == ["C4wYpLfLEVk", "iEc9box6muF(Pse3KU84w58(Y18hoPbASeo))"])
        #expect(ids(groups.workspaces) == [["C4wYpLfLEVk", "iEc9box6muF(Pse3KU84w58(Y18hoPbASeo))"]])
        #expect(ids(groups.archived) == [["Tg1qhqfJq47"]])
    }

    @Test func workspacesListPinnedSessionsFirstThenNewestFirstWithChildrenOldestFirst() {
        let groups = sessionGroups(listing([
            session("a"), session("p1", pinned: true), session("b"), session("a1", parent: "a"),
            session("a2", parent: "a", archived: true), session("a1x", parent: "a1"),
            session("p2", pinned: true), session("old", archived: true), session("old1", parent: "old", archived: true),
            session("gone", archived: true),
        ]), hidden: [])
        #expect(groups.workspaces.map(\.id) == ["v", "w"])
        #expect(ids(groups.workspaces) == [[], ["p2", "p1", "b", "a(a1(a1x) a2)"]])
        #expect(ids(groups.archived) == [["gone", "old(old1)"]])
        #expect(groups.archived.map(\.id) == ["w"])
    }

    @Test func activeListsEverySessionNotParkedAcrossWorkspaces() {
        let groups = sessionGroups(listing([
            session("idle"), session("run", .running), session("child", .running, parent: "idle"),
            session("wait", .requiresAction, pinned: true), session("old", .running, archived: true),
            session("parked", .parked, in: "v"), session("bg", .background, in: "v"),
        ]), hidden: [])
        #expect(tree(groups.active) == ["bg", "wait", "run", "idle(child)"])
        #expect(ids(groups.workspaces) == [["bg", "parked"], ["wait", "run", "idle(child)"]])
    }

    @Test func activeListsParkedSessionsWithASessionBeneathNotParked() {
        let groups = sessionGroups(listing([
            session("p", .parked), session("p1", .running, parent: "p"),
            session("g", .parked), session("g1", .parked, parent: "g"), session("g2", .requiresAction, parent: "g1"),
            session("all", .parked), session("all1", .parked, parent: "all"), session("all2", .parked, parent: "all1"),
        ]), hidden: [])
        #expect(tree(groups.active) == ["g(g1(g2))", "p(p1)"])
    }

    @Test func followsOxdOrderNotCreationTime() {
        // A session appended after the others is the newest, whatever its
        // created_at, as session/created appends it.
        var listing = listing([session("a"), session("b")])
        listing.sessions["z"] = session("z")
        listing.order["w"]!.append("z")
        #expect(ids(sessionGroups(listing, hidden: []).workspaces) == [[], ["z", "b", "a"]])
    }

    @Test func hiddenSessionsAndWorkspacesAreLeftOut() {
        let groups = sessionGroups(listing([
            session("a"), session("b"), session("b1", parent: "b"), session("b2", parent: "b"), session("v1", in: "v"),
        ]), hidden: ["a", "b1", "v"])
        #expect(groups.workspaces.map(\.id) == ["w"])
        #expect(ids(groups.workspaces) == [["b(b2)"]])
    }

    @Test func everyWorkspaceListsByName() {
        let listing = Listing(
            workspaces: [
                Workspace(id: "w", path: "/src/w"), Workspace(id: "Beta", path: "/src/Beta"),
                Workspace(id: "alpha", path: "/src/alpha"), Workspace(id: "a10", path: "/src/a10"),
                Workspace(id: "a9", path: "/src/a9"),
            ],
            sessions: [])
        #expect(sessionGroups(listing, hidden: []).workspaces.map(\.id) == ["a9", "a10", "alpha", "Beta", "w"])
    }

    @Test func orderListsTheShownRowsAndSkipsClosedGroups() {
        let groups = sessionGroups(listing([
            session("idle"), session("run", .running), session("old", archived: true), session("nap", .parked),
            session("nap1", .parked, parent: "nap"), session("v1", in: "v"),
        ]), hidden: [])
        func order(_ collapsed: Set<SidebarGroup>) -> [String] {
            sidebarOrder(groups, collapsed: collapsed).map { "\($0.group):\($0.session)" }
        }
        let active = ["active:v1", "active:run", "active:idle"]
        let v = ["workspace(\"v\"):v1"]
        let w = ["workspace(\"w\"):nap", "workspace(\"w\"):nap1", "workspace(\"w\"):run", "workspace(\"w\"):idle"]
        let archived = ["archivedWorkspace(\"w\"):old"]
        #expect(order([]) == active + v + w + archived)
        #expect(order([.active]) == v + w + archived)
        #expect(order([.workspace("w")]) == active + v + archived)
        #expect(order([.workspaces, .archivedWorkspace("w")]) == active)
        #expect(order([.archived]) == active + v + w)
    }
}

