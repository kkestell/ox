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

    // hidesWhenClosed is whether a closed workspace leaves out the session or
    // any session beneath it.
    public var hidesWhenClosed: Bool {
        !active || children.contains(where: \.hidesWhenClosed)
    }
}

// WorkspaceSessions is a workspace and the top-level sessions listed under it.
public struct WorkspaceSessions: Sendable, Equatable, Identifiable {
    public let workspace: Workspace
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
    case workspaces, archived

    public var title: String {
        switch self {
        case .workspaces: "Workspaces"
        case .archived: "Archived"
        }
    }
}

// SidebarGroup is the group a session's row shows in: a workspace within
// Workspaces or within Archived, which the user can close.
public enum SidebarGroup: Hashable, Sendable {
    case workspace(String)
    case archivedWorkspace(String)
}

// sessionGroups groups the sessions that are not hidden. Each workspace lists
// its pinned top-level sessions first and then the others, each newest first,
// and its archived ones newest first. A session's children follow it, archived
// or not. A shown session's parent is shown, since destroying acts on whole
// families.
public func sessionGroups(_ listing: Listing, hidden: Set<String>) -> SessionGroups {
    let all = byName(listing.workspaces.filter { !hidden.contains($0.id) }).map { workspace in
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
            sessions: nodes.filter(\.session.pinned) + nodes.filter { !$0.session.pinned })
    }
    let archived = all.map {
        WorkspaceSessions(workspace: $0.workspace, sessions: $0.top.filter(\.session.archived))
    }
    return SessionGroups(
        workspaces: current,
        archived: archived.filter { !$0.sessions.isEmpty })
}

// SidebarRow is a session's row in the sidebar: the group it shows in, and
// the session. A child whose parent is archived and it is not, or the other
// way, shows in both sections.
public struct SidebarRow: Hashable, Sendable {
    public let group: SidebarGroup
    public let session: String

    public init(group: SidebarGroup, session: String) {
        self.group = group
        self.session = session
    }
}

// familyOpen is whether a session's row shows the sessions beneath it: under
// Workspaces until the user closes it, and under Archived once the user opens
// it.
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

// shownSessions is the sessions a workspace lists: all of them while it is
// open, and while it is closed only the active ones, each under the sessions
// above it.
public func shownSessions(_ nodes: [SessionNode], closed: Bool) -> [SessionNode] {
    guard closed else { return nodes }
    return nodes.filter(\.active).map {
        SessionNode(session: $0.session, children: shownSessions($0.children, closed: true))
    }
}

// sidebarOrder is the session rows the sidebar shows in section, from top to
// bottom, keeping only active sessions in closed workspaces and skipping
// closed families.
public func sidebarOrder(
    _ groups: SessionGroups, section: SidebarSection, collapsed: Set<SidebarGroup>, toggled: Set<SidebarRow> = []
) -> [SidebarRow] {
    func rows(_ nodes: [SessionNode], in group: SidebarGroup) -> [SidebarRow] {
        sidebarEntries(shownSessions(nodes, closed: collapsed.contains(group)), in: group, toggled: toggled)
            .map(\.row)
    }
    return switch section {
    case .workspaces: groups.workspaces.flatMap { rows($0.sessions, in: .workspace($0.id)) }
    case .archived: groups.archived.flatMap { rows($0.sessions, in: .archivedWorkspace($0.id)) }
    }
}
