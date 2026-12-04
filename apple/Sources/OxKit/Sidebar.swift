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

    // active is whether the session or any session beneath it is not parked.
    public var active: Bool {
        session.state != .parked || children.contains(where: \.active)
    }
}

// WorkspaceSessions is a workspace and the top-level sessions listed under it.
public struct WorkspaceSessions: Sendable, Equatable, Identifiable {
    public let workspace: Workspace
    public let sessions: [SessionNode]
    public var id: String { workspace.id }
}

// SessionGroups is what the sidebar lists, each top-level session with its
// children beneath it: the active ones, those not archived where the session
// or any session beneath it is not parked, across every workspace; each
// workspace's sessions that are not archived; and the archived ones of each
// workspace that has any.
public struct SessionGroups: Sendable, Equatable {
    public let active: [SessionNode]
    public let workspaces: [WorkspaceSessions]
    public let archived: [WorkspaceSessions]

    public static let empty = SessionGroups(active: [], workspaces: [], archived: [])
}

// SidebarGroup is a group the user can close in the sidebar: one of the
// three top groups, or a workspace within Workspaces or within Archived.
public enum SidebarGroup: Hashable, Sendable {
    case active, workspaces, archived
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
        active: current.flatMap(\.sessions).filter(\.active),
        workspaces: current,
        archived: archived.filter { !$0.sessions.isEmpty })
}

// SidebarRow is a session's row in the sidebar: the group it shows in, and
// the session. A session in an active family has a row under Active and one
// under its workspace.
public struct SidebarRow: Hashable, Sendable {
    public let group: SidebarGroup
    public let session: String

    public init(group: SidebarGroup, session: String) {
        self.group = group
        self.session = session
    }
}

// sidebarOrder is the session rows the sidebar shows, from top to bottom,
// skipping closed groups.
public func sidebarOrder(_ groups: SessionGroups, collapsed: Set<SidebarGroup>) -> [SidebarRow] {
    func rows(_ nodes: [SessionNode], in group: SidebarGroup) -> [SidebarRow] {
        collapsed.contains(group) ? [] : nodes.flatMap { $0.flattened() }.map {
            SidebarRow(group: group, session: $0.session.id)
        }
    }
    var order = rows(groups.active, in: .active)
    if !collapsed.contains(.workspaces) {
        order += groups.workspaces.flatMap { rows($0.sessions, in: .workspace($0.id)) }
    }
    if !collapsed.contains(.archived) {
        order += groups.archived.flatMap { rows($0.sessions, in: .archivedWorkspace($0.id)) }
    }
    return order
}
