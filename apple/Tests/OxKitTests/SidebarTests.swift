import Foundation
import Testing
@testable import OxKit

private func session(
    _ id: Int, _ state: Any = "Ready", in workspace: String = "/w", parent: Int? = nil, asking: Bool = false,
    archived: Bool = false, unread: String? = nil, processes: [[String: Any]] = []
) -> Session {
    decoded(sessionFields(
        id, state, parent: parent, in: workspace, archived: archived, asking: asking, unread: unread,
        processes: processes))
}

// tree lays sessions out as "id(children)" strings.
private func tree(_ nodes: [SessionNode]) -> [String] {
    nodes.map { $0.children.isEmpty ? $0.id : "\($0.id)(\(tree($0.children).joined(separator: " ")))" }
}

// ids lays each workspace's sessions out as trees.
private func ids(_ entries: [WorkspaceSessions]) -> [[String]] {
    entries.map { tree($0.sessions) }
}

// listing lists sessions in two workspaces, /w and /v.
private func listing(_ sessions: [Session]) -> Listing {
    var listing = Listing()
    listing.workspaces = [Workspace(path: "/w"), Workspace(path: "/v")]
    for session in sessions { listing.put(session) }
    return listing
}

private func draft(_ id: String, in workspace: String) -> NewSession {
    NewSession(id: id, form: NewSessionForm(workspaceID: workspace, harness: "ox"))
}

@Suite struct SidebarTests {
    @Test func workspacesListSessionsNewestFirstWithChildrenOldestFirst() {
        let groups = sessionGroups(listing([
            session(1), session(2), session(3, parent: 1), session(4, parent: 1, archived: true), session(5, parent: 3),
            session(6, archived: true), session(7, parent: 6, archived: true), session(8, archived: true), session(10),
        ]))
        #expect(groups.workspaces.map(\.id) == ["/v", "/w"])
        #expect(ids(groups.workspaces) == [[], ["10", "2", "1(3(5) 4)"]])
        #expect(ids(groups.archived) == [["8", "6(7)"]])
        #expect(groups.archived.map(\.id) == ["/w"])
    }

    // A child can start elsewhere, but it stays beneath its parent.
    @Test func aWorkspaceIsWhereATopLevelSessionStarted() {
        let listing = listing([session(1, in: "/v"), session(2, in: "/w", parent: 1)])
        #expect(ids(sessionGroups(listing).workspaces) == [["1(2)"], []])
        #expect(listing.workspace(of: listing.sessions["2"]!) == "/v")
        #expect(listing.hasSessions("/v"))
        #expect(!listing.hasSessions("/w"))
    }

    @Test func activeListsSessionsNotParkedAndThoseAboveThem() {
        let groups = sessionGroups(listing([
            session(1), session(2, working), session(3, working, parent: 1), session(4, asking: true),
            session(5, working, archived: true), session(6, parked, in: "/v"),
            session(7, parked, in: "/v", processes: [process("p")]),
            session(8, parked), session(9, parked, parent: 8), session(10, parent: 9, asking: true),
            session(11, parked, parent: 2), session(12, parked, parent: 2, archived: true),
        ]))
        #expect(groups.workspaces.map { tree(activeSessions($0.sessions)) } == [["7"], ["8(9(10))", "4", "2", "1(3)"]])
    }

    @Test func everyWorkspaceListsByName() {
        var listing = Listing()
        listing.workspaces = ["w", "Beta", "alpha", "a10", "a9"].map { Workspace(path: "/src/\($0)") }
            + [Workspace(path: "/src/z", name: "Avocado")]
        #expect(sessionGroups(listing).workspaces.map(\.workspace.displayName) == ["a9", "a10", "alpha", "Avocado", "Beta", "w"])
    }

    @Test func orderListsTheShownSectionsRowsAndSkipsClosedWorkspaces() {
        let groups = sessionGroups(listing([
            session(1), session(2, working), session(3, parked, archived: true), session(4, parked),
            session(5, parked, parent: 4), session(6, in: "/v"),
        ]))
        func order(_ section: SidebarSection, _ collapsed: Set<SidebarGroup> = []) -> [String] {
            sidebarOrder(
                shownGroups(groups, in: section), collapsed: collapsed,
                open: [SidebarRow(group: .workspace("/w"), session: "4")]
            ).map { $0.item.chat ?? "" }
        }
        #expect(order(.workspaces) == ["6", "4", "5", "2", "1"])
        #expect(order(.active) == ["6", "2", "1"])
        #expect(order(.archived) == ["3"])
        #expect(order(.workspaces, [.workspace("/w")]) == ["6"], "a closed workspace lists no sessions")
        #expect(order(.active, [.workspace("/w")]) == ["6"], "Active closes the workspaces Workspaces closes")
        #expect(order(.archived, [.workspace("/w")]) == ["3"], "Archived opens and closes apart")
        #expect(order(.archived, [.archivedWorkspace("/w")]) == [])
    }

    @Test func activeLeavesOutWorkspacesWithNothingToList() {
        let sessions = listing([session(1, parked), session(2, working, in: "/v")])
        func shown(_ drafts: [NewSession], in section: SidebarSection) -> [String] {
            shownGroups(sessionGroups(sessions, drafts: drafts), in: section).map(\.workspace.id)
        }
        #expect(shown([], in: .workspaces) == ["/v", "/w"])
        #expect(shown([], in: .active) == ["/v"])
        #expect(shown([draft("d", in: "/w")], in: .active) == ["/v", "/w"], "a draft keeps its workspace shown")
    }

    @Test func draftsLeadTheirWorkspaceNewestFirstInWorkspacesAndActive() {
        let groups = sessionGroups(
            listing([session(1, parked), session(2, archived: true)]),
            drafts: [draft("d1", in: "/w"), draft("d2", in: "/v"), draft("d3", in: "/w")])
        func order(_ section: SidebarSection, _ collapsed: Set<SidebarGroup> = []) -> [Selection] {
            sidebarOrder(shownGroups(groups, in: section), collapsed: collapsed).map(\.item)
        }
        #expect(order(.workspaces) == [.newSession("d2"), .newSession("d3"), .newSession("d1"), .session("1")])
        #expect(order(.active) == [.newSession("d2"), .newSession("d3"), .newSession("d1")])
        #expect(order(.archived) == [.session("2")])
        #expect(order(.workspaces, [.workspace("/w")]) == [.newSession("d2")], "a closed workspace hides its drafts")
    }

    @Test func aClosedFamilyShowsThePathToEachSessionThatNeedsTheUser() {
        let groups = sessionGroups(listing([
            session(1), session(2, parent: 1), session(3, parent: 1), session(4, parent: 2, asking: true),
            session(5, parent: 2), session(6), session(7, parent: 6, asking: true, archived: true),
        ]))
        func order(_ open: Set<SidebarRow> = []) -> [String] {
            sidebarOrder(shownGroups(groups, in: .workspaces), collapsed: [], open: open).map { $0.item.chat ?? "" }
        }
        let top = SidebarRow(group: .workspace("/w"), session: "1")
        let child = SidebarRow(group: .workspace("/w"), session: "2")
        #expect(order() == ["6", "1", "2", "4"], "an archived session does not wait on the user")
        #expect(order([top]) == ["6", "1", "2", "4", "3"])
        #expect(order([top, child]) == ["6", "1", "2", "4", "5", "3"])
        let entries = sidebarEntries(groups.workspaces[1].sessions, in: .workspace("/w"), open: [top])
        #expect(entries.map(\.hasChildren) == [true, true, true, false, false])
        #expect(entries.map(\.depth) == [0, 0, 1, 2, 1])
    }

    // Two folders of one name are told apart by their paths.
    @Test func aPickerNamesAWorkspaceByItsPathWhenItsNameIsShared() {
        let workspaces = [Workspace(path: "/a/app"), Workspace(path: "/b/app"), Workspace(path: "/c/web")]
        #expect(workspaces.map { pickerLabel($0, among: workspaces) } == ["/a/app", "/b/app", "web"])
        var listing = Listing()
        listing.workspaces = workspaces
        #expect(sessionGroups(listing).workspaces.map(\.label) == ["/a/app", "/b/app", "web"])
    }

    @Test func aCheckoutWithUnfinishedWorkAndNoSessionListsUnderItsWorkspace() {
        func checkout(_ path: String, changed: Bool = false, unmerged: Int = 0) -> Checkout {
            Checkout(path: path, head: "main", changed: changed, unmerged: unmerged)
        }
        var repositories = Repositories()
        repositories.put(
            Repository(id: "w", base: "main", checkouts: [
                checkout("/w", changed: true), checkout("/w-done"), checkout("/w-used", changed: true),
                checkout("/w-child", changed: true), checkout("/w-archived", changed: true),
                checkout("/w-left", unmerged: 2),
            ]), scan: 1)
        // No workspace is at its main checkout.
        repositories.put(
            Repository(id: "v", base: "main", checkouts: [checkout("/main"), checkout("/v"), checkout("/v-b", changed: true)]),
            scan: 1)
        var listing = listing([])
        for (id, directory, parent, archived) in [
            (1, "/w-used/src", nil, false), (2, "/w-child", 1, false), (3, "/w-archived", 1, true),
        ] as [(Int, String, Int?, Bool)] {
            var fields = sessionFields(id, "Ready", parent: parent, in: "/w", archived: archived)
            fields["directory"] = directory
            listing.put(decoded(fields))
        }
        let groups = sessionGroups(listing)
        let strays = repositories.strays(groups.workspaces)
        #expect(strays.mapValues { $0.map(\.checkout.path) } == ["/w": ["/w", "/w-archived", "/w-left"], "/v": ["/v-b"]])
        let shown = shownGroups(groups, in: .workspaces, strays: strays)
        #expect(sidebarOrder(shown, collapsed: []).first?.item == .checkout("/v-b"))
        #expect(repositories.place(of: "/w-used/src")?.checkout.path == "/w-used")
    }
}
