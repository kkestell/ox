import Foundation
import Testing
@testable import OxKit

private func session(
    _ id: String, _ state: SessionState = .idle, in workspace: String = "w", parent: String? = nil,
    pinned: Bool = false, archived: Bool = false
) -> Session {
    Session(
        id: id, workspaceID: workspace, label: id, directory: "/\(workspace)", state: state,
        child: parent.map { Session.Child(parentID: $0, name: id) }, archived: archived, pinned: pinned, harness: "claude")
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
            Data(try fixture("list.jsonl")[0].utf8), replies: { _ in Request.workspaceList.definition.reply })
        else {
            Issue.record("no listing")
            return
        }
        let created = try #require(listing.sessions["pinned"]?.createdAt)
        #expect(abs(created.timeIntervalSince1970 - 1_796_133_604.25) < 0.001)
        let groups = sessionGroups(listing, hidden: [])
        #expect(ids(groups.workspaces) == [["pinned", "top(child(grandchild))"]])
        #expect(ids(groups.archived) == [["archived"]])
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

    @Test func activeListsEverySessionNotParkedAndEveryPinnedOne() {
        let groups = sessionGroups(listing([
            session("idle"), session("run", .running), session("child", .running, parent: "idle"),
            session("wait", .requiresAction, pinned: true), session("old", .running, archived: true),
            session("parked", .parked, in: "v"), session("bg", .background, in: "v"),
            session("nap", .parked, pinned: true), session("nap1", .parked, parent: "nap"),
        ]), hidden: [])
        #expect(ids(groups.workspaces) == [["bg", "parked"], ["nap(nap1)", "wait", "run", "idle(child)"]])
        #expect(groups.workspaces.map { tree(activeSessions($0.sessions)) }
            == [["bg"], ["nap", "wait", "run", "idle(child)"]])
    }

    @Test func activeListsParkedSessionsWithASessionBeneathNotParked() {
        let groups = sessionGroups(listing([
            session("p", .parked), session("p1", .running, parent: "p"),
            session("g", .parked), session("g1", .parked, parent: "g"), session("g2", .requiresAction, parent: "g1"),
            session("all", .parked), session("all1", .parked, parent: "all"), session("all2", .parked, parent: "all1"),
        ]), hidden: [])
        #expect(tree(activeSessions(groups.workspaces[1].sessions)) == ["g(g1(g2))", "p(p1)"])
    }

    @Test func activeLeavesOutParkedAndArchivedChildren() {
        let groups = sessionGroups(listing([
            session("top", .running), session("idle", parent: "top"), session("parked", .parked, parent: "top"),
            session("archived", .parked, parent: "top", archived: true),
            session("quiet"), session("quiet1", .parked, parent: "quiet"),
            session("done"), session("done1", parent: "done"),
        ]), hidden: [])
        #expect(tree(activeSessions(groups.workspaces[1].sessions)) == ["done(done1)", "quiet", "top(idle)"])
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

    @Test func orderListsTheShownSectionsRowsAndSkipsClosedWorkspaces() {
        let groups = sessionGroups(listing([
            session("idle"), session("run", .running), session("old", .parked, archived: true), session("nap", .parked),
            session("nap1", .parked, parent: "nap"), session("v1", in: "v"),
        ]), hidden: [])
        func order(_ section: SidebarSection, _ collapsed: Set<SidebarGroup> = []) -> [String] {
            sidebarOrder(
                groups, section: section, collapsed: collapsed, open: [SidebarRow(group: .workspace("w"), session: "nap")]
            ).map { "\($0.group):\($0.item.id)" }
        }
        let v = ["workspace(\"v\"):v1"]
        let w = ["workspace(\"w\"):nap", "workspace(\"w\"):nap1", "workspace(\"w\"):run", "workspace(\"w\"):idle"]
        let archived = ["archivedWorkspace(\"w\"):old"]
        #expect(order(.workspaces) == v + w)
        #expect(order(.active) == v + ["workspace(\"w\"):run", "workspace(\"w\"):idle"])
        #expect(order(.archived) == archived)
        #expect(order(.workspaces, [.workspace("w")]) == v, "a closed workspace lists no sessions")
        #expect(order(.active, [.workspace("w")]) == v, "Active closes the workspaces Workspaces closes")
        #expect(order(.archived, [.workspace("w")]) == archived, "Archived opens and closes apart")
        #expect(order(.archived, [.archivedWorkspace("w")]) == [])
    }

    @Test func activeLeavesOutWorkspacesWithNothingToList() {
        let defaults = Catalog.Defaults(harness: "claude", settings: Settings(model: "m", permissionMode: "manual"))
        let sessions = listing([session("nap", .parked), session("run", .running, in: "v")])
        func shown(_ drafts: [NewSession], in section: SidebarSection) -> [String] {
            shownGroups(sessionGroups(sessions, drafts: drafts, hidden: []), in: section).map(\.workspace.id)
        }
        #expect(shown([], in: .workspaces) == ["v", "w"])
        #expect(shown([], in: .active) == ["v"])
        let draft = NewSession(id: "d", form: NewSessionForm(workspaceID: "w", defaults: defaults))
        #expect(shown([draft], in: .active) == ["v", "w"], "a draft keeps its workspace shown")
    }

    @Test func draftsLeadTheirWorkspaceNewestFirstInWorkspacesAndActive() {
        let defaults = Catalog.Defaults(harness: "claude", settings: Settings(model: "m", permissionMode: "manual"))
        func draft(_ id: String, in workspace: String) -> NewSession {
            NewSession(id: id, form: NewSessionForm(workspaceID: workspace, defaults: defaults))
        }
        let groups = sessionGroups(
            listing([session("p", pinned: true), session("nap", .parked), session("old", archived: true)]),
            drafts: [draft("d1", in: "w"), draft("d2", in: "v"), draft("d3", in: "w")], hidden: [])
        #expect(groups.workspaces.map(\.drafts) == [["d2"], ["d3", "d1"]])
        #expect(groups.archived.map(\.drafts) == [[]])
        func order(_ section: SidebarSection, _ collapsed: Set<SidebarGroup> = []) -> [Selection] {
            sidebarOrder(groups, section: section, collapsed: collapsed).map(\.item)
        }
        #expect(order(.workspaces) == [.newSession("d2"), .newSession("d3"), .newSession("d1"), .session("p"), .session("nap")])
        #expect(order(.active) == [.newSession("d2"), .newSession("d3"), .newSession("d1"), .session("p")])
        #expect(order(.archived) == [.session("old")])
        #expect(order(.workspaces, [.workspace("w")]) == [.newSession("d2")], "a closed workspace hides its drafts")
    }

    @Test func familiesAreClosedUntilOpened() {
        let groups = sessionGroups(listing([
            session("p"), session("c", parent: "p"),
            session("old", archived: true), session("old1", parent: "old", archived: true),
        ]), hidden: [])
        func order(_ section: SidebarSection, _ open: Set<SidebarRow> = []) -> [String] {
            sidebarOrder(groups, section: section, collapsed: [], open: open).map(\.item.id)
        }
        let p = SidebarRow(group: .workspace("w"), session: "p")
        let old = SidebarRow(group: .archivedWorkspace("w"), session: "old")
        #expect(order(.workspaces) == ["p"])
        #expect(order(.workspaces, [p]) == ["p", "c"])
        #expect(order(.archived) == ["old"])
        #expect(order(.archived, [old]) == ["old", "old1"])
        let entries = sidebarEntries(groups.workspaces[1].sessions, in: .workspace("w"), open: [p])
        #expect(entries.map(\.hasChildren) == [true, false])
    }

    @Test func aClosedFamilyShowsThePathToEachSessionWaitingOnTheUser() {
        let groups = sessionGroups(listing([
            session("p"), session("c", parent: "p"), session("sibling", parent: "p"),
            session("g", .requiresAction, parent: "c"), session("g2", parent: "c"),
            session("q"), session("asks", .requiresAction, parent: "q", archived: true),
        ]), hidden: [])
        func order(_ open: Set<SidebarRow> = []) -> [String] {
            sidebarOrder(groups, section: .workspaces, collapsed: [], open: open).map(\.item.id)
        }
        let p = SidebarRow(group: .workspace("w"), session: "p")
        let c = SidebarRow(group: .workspace("w"), session: "c")
        #expect(order() == ["q", "p", "c", "g"], "an archived session does not wait on the user")
        #expect(order([p]) == ["q", "p", "c", "g", "sibling"])
        #expect(order([p, c]) == ["q", "p", "c", "g", "g2", "sibling"])
    }

    @Test func aSessionsMarkPutsWaitingAndRunningAheadOfUnread() {
        func mark(_ state: SessionState, unread: Bool = false, archived: Bool = false) -> SessionMark {
            sessionMark(session("s", state, archived: archived), unread: unread)
        }
        #expect(mark(.requiresAction, unread: true) == .waiting)
        #expect(mark(.running, unread: true) == .running)
        #expect(mark(.background, unread: true) == .unread)
        #expect(mark(.background) == .background)
        #expect(mark(.idle, unread: true) == .unread)
        #expect(mark(.idle) == .age)
        #expect(mark(.parked) == .age)
        #expect(mark(.requiresAction, archived: true) == .age, "an archived session shows no state")
        #expect(mark(.running, unread: true, archived: true) == .unread)
    }

    @Test func shortAgeShowsTheLargestWholeUnit() {
        let created = Date(timeIntervalSinceReferenceDate: 0)
        func age(_ seconds: TimeInterval) -> String { shortAge(since: created, now: created + seconds) }
        let minute: TimeInterval = 60, hour = 60 * minute, day = 24 * hour
        #expect(age(59) == "now")
        #expect(age(2 * minute) == "2m")
        #expect(age(hour - 1) == "59m")
        #expect(age(4 * hour + 30 * minute) == "4h")
        #expect(age(2 * day + 23 * hour) == "2d")
        #expect(age(15 * day) == "2w")
        #expect(age(800 * day) == "2y")
    }
}
