import Foundation

// byName orders workspaces by name, as Finder does, and by path among
// workspaces with the same name.
public func byName(_ workspaces: [Workspace]) -> [Workspace] {
    workspaces.sorted {
        switch $0.name.localizedStandardCompare($1.name) {
        case .orderedAscending: true
        case .orderedDescending: false
        case .orderedSame: $0.path < $1.path
        }
    }
}

// SessionNode is a session the sidebar shows and its children beneath it,
// oldest first.
public struct SessionNode: Sendable, Equatable, Identifiable {
    public let session: Session
    public let children: [SessionNode]
    public var id: String { session.id }

    // flattened is the session and every session beneath it, from top to
    // bottom, each with its depth below this one.
    public func flattened(depth: Int = 0) -> [(session: Session, depth: Int)] {
        [(session, depth)] + children.flatMap { $0.flattened(depth: depth + 1) }
    }

    // active is whether the session or any session beneath it is neither
    // parked nor archived.
    public var active: Bool {
        (session.state != .parked && !session.archived) || children.contains(where: \.active)
    }
}

// WorkspaceSessions is a workspace and what is listed under it: its drafts,
// newest first, and its top-level sessions.
public struct WorkspaceSessions: Sendable, Equatable, Identifiable {
    public let workspace: Workspace
    public let drafts: [String]
    public let sessions: [SessionNode]
    public var id: String { workspace.id }
}

// SessionGroups is what the sidebar lists, each top-level session with its
// children beneath it: each workspace's sessions that are not archived, and
// the archived ones of each workspace that has any.
public struct SessionGroups: Sendable, Equatable {
    public let workspaces: [WorkspaceSessions]
    public let archived: [WorkspaceSessions]

    public static let empty = SessionGroups(workspaces: [], archived: [])
}

// SidebarSection is the part of the session list the sidebar shows, one at a
// time.
public enum SidebarSection: String, CaseIterable, Hashable, Sendable {
    case workspaces, active, archived

    public var title: String {
        switch self {
        case .workspaces: "Workspaces"
        case .active: "Active"
        case .archived: "Archived"
        }
    }
}

// SidebarGroup is the group a session's row shows in: a workspace within
// Workspaces and Active, or within Archived, which the user can close.
public enum SidebarGroup: Hashable, Sendable {
    case workspace(String)
    case archivedWorkspace(String)
}

// shownWorkspaces is the listing's workspaces that are not hidden, by name.
public func shownWorkspaces(_ listing: Listing, hidden: Set<String>) -> [Workspace] {
    byName(listing.workspaces.filter { !hidden.contains($0.id) })
}

// sessionGroups groups the sessions that are not hidden. Each workspace lists
// its drafts first, newest first, then its pinned top-level sessions and then
// the others, each newest first, and its archived ones newest first. A
// session's children follow it, archived or not. A shown session's parent is
// shown, since only a session without children can be destroyed. drafts are
// the listed drafts, oldest first.
public func sessionGroups(_ listing: Listing, drafts: [NewSession] = [], hidden: Set<String>) -> SessionGroups {
    let all = shownWorkspaces(listing, hidden: hidden).map { workspace in
        let shown = (listing.order[workspace.id] ?? []).compactMap { listing.sessions[$0] }.filter {
            !hidden.contains($0.id)
        }
        let byParent = Dictionary(grouping: shown) { $0.parentID ?? "" }
        func node(_ session: Session) -> SessionNode {
            SessionNode(session: session, children: (byParent[session.id] ?? []).map(node))
        }
        return (workspace: workspace, top: (byParent[""] ?? []).reversed().map(node))
    }
    let current = all.map { entry in
        let nodes = entry.top.filter { !$0.session.archived }
        return WorkspaceSessions(
            workspace: entry.workspace,
            drafts: drafts.reversed().filter { $0.form.workspaceID == entry.workspace.id }.map(\.id),
            sessions: nodes.filter(\.session.pinned) + nodes.filter { !$0.session.pinned })
    }
    let archived = all.map {
        WorkspaceSessions(workspace: $0.workspace, drafts: [], sessions: $0.top.filter(\.session.archived))
    }
    return SessionGroups(
        workspaces: current,
        archived: archived.filter { !$0.sessions.isEmpty })
}

// Selection is what the detail shows: a session, or a new-session draft.
public enum Selection: Hashable, Sendable {
    case session(String)
    case newSession(String)

    // id is the session's or draft's ID, which keys its chat.
    public var id: String {
        switch self {
        case .session(let id), .newSession(let id): id
        }
    }
}

// SidebarRow is a row in the sidebar: the group it shows in, and the session
// or draft it selects. A child whose parent is archived and it is not, or the
// other way, shows in both sections.
public struct SidebarRow: Hashable, Sendable {
    public let group: SidebarGroup
    public let item: Selection

    public init(group: SidebarGroup, item: Selection) {
        self.group = group
        self.item = item
    }

    public init(group: SidebarGroup, session: String) {
        self.init(group: group, item: .session(session))
    }
}

// familyOpen is whether a session's row shows the sessions beneath it: under
// Workspaces and Active until the user closes it, and under Archived once the
// user opens it.
public func familyOpen(_ row: SidebarRow, toggled: Set<SidebarRow>) -> Bool {
    switch row.group {
    case .workspace: !toggled.contains(row)
    case .archivedWorkspace: toggled.contains(row)
    }
}

// SidebarEntry is a session's row as the sidebar shows it: its depth below
// its top-level session, and whether it has sessions beneath it.
public struct SidebarEntry: Sendable, Identifiable {
    public let row: SidebarRow
    public let session: Session
    public let hasChildren: Bool
    public let depth: Int
    public var id: SidebarRow { row }
}

// sidebarEntries is the rows of nodes in group, from top to bottom, each
// session followed by the sessions beneath it while its family is open.
public func sidebarEntries(
    _ nodes: [SessionNode], in group: SidebarGroup, toggled: Set<SidebarRow>
) -> [SidebarEntry] {
    func entries(_ node: SessionNode, depth: Int) -> [SidebarEntry] {
        let row = SidebarRow(group: group, session: node.session.id)
        let entry = SidebarEntry(row: row, session: node.session, hasChildren: !node.children.isEmpty, depth: depth)
        guard familyOpen(row, toggled: toggled) else { return [entry] }
        return [entry] + node.children.flatMap { entries($0, depth: depth + 1) }
    }
    return nodes.flatMap { entries($0, depth: 0) }
}

// activeSessions is the sessions Active lists: those that are pinned, neither
// parked nor archived, or above such a session.
public func activeSessions(_ nodes: [SessionNode]) -> [SessionNode] {
    nodes.filter { $0.active || $0.session.pinned }.map {
        SessionNode(session: $0.session, children: activeSessions($0.children))
    }
}

// ShownGroup is a workspace's group as a section shows it, with the drafts
// and sessions it lists while open.
public struct ShownGroup: Sendable, Identifiable {
    public let group: SidebarGroup
    public let workspace: Workspace
    public let drafts: [String]
    public let sessions: [SessionNode]
    public var id: SidebarGroup { group }
}

// shownGroups is the workspace groups section shows, from top to bottom.
// Workspaces and Active list each workspace's drafts. Active shows only the
// workspaces with a draft or a session it lists.
public func shownGroups(_ groups: SessionGroups, in section: SidebarSection) -> [ShownGroup] {
    switch section {
    case .workspaces:
        groups.workspaces.map {
            ShownGroup(group: .workspace($0.id), workspace: $0.workspace, drafts: $0.drafts, sessions: $0.sessions)
        }
    case .active:
        groups.workspaces.map {
            ShownGroup(
                group: .workspace($0.id), workspace: $0.workspace, drafts: $0.drafts,
                sessions: activeSessions($0.sessions))
        }.filter { !$0.drafts.isEmpty || !$0.sessions.isEmpty }
    case .archived:
        groups.archived.map {
            ShownGroup(group: .archivedWorkspace($0.id), workspace: $0.workspace, drafts: [], sessions: $0.sessions)
        }
    }
}

// sidebarOrder is the rows the sidebar shows in section, from top to bottom:
// each open workspace's drafts and then its sessions, skipping closed
// families.
public func sidebarOrder(
    _ groups: SessionGroups, section: SidebarSection, collapsed: Set<SidebarGroup>, toggled: Set<SidebarRow> = []
) -> [SidebarRow] {
    shownGroups(groups, in: section).flatMap { shown -> [SidebarRow] in
        guard !collapsed.contains(shown.group) else { return [] }
        return shown.drafts.map { SidebarRow(group: shown.group, item: .newSession($0)) }
            + sidebarEntries(shown.sessions, in: shown.group, toggled: toggled).map(\.row)
    }
}
