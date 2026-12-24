import Foundation

// byName orders workspaces by name, as Finder does, and by path among
// workspaces with the same name.
public func byName(_ workspaces: [Workspace]) -> [Workspace] {
    workspaces.sorted {
        switch $0.displayName.localizedStandardCompare($1.displayName) {
        case .orderedAscending: true
        case .orderedDescending: false
        case .orderedSame: $0.path < $1.path
        }
    }
}

// pickerLabel is how a picker of workspaces names the workspace: by its path
// when another of them has the same name, and by its name otherwise.
public func pickerLabel(_ workspace: Workspace, among workspaces: [Workspace]) -> String {
    let shared = workspaces.contains { $0.id != workspace.id && $0.displayName == workspace.displayName }
    return shared ? workspace.path : workspace.displayName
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
        (session.activity != .parked && !session.archived) || children.contains(where: \.active)
    }

    // needsAttention is whether the session or any session beneath it is
    // unread, or is not archived and runs or waits on the user.
    public var needsAttention: Bool {
        session.unread != nil || (!session.archived && session.isWorking)
            || children.contains(where: \.needsAttention)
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
    case active, workspaces, archived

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

// sessionGroups groups the sessions. Each workspace lists its drafts first,
// newest first, then its top-level sessions, newest first. A session's
// children follow it, archived or not. drafts are the listed drafts, oldest
// first.
public func sessionGroups(_ listing: Listing, drafts: [NewSession] = []) -> SessionGroups {
    let byParent = Dictionary(grouping: listing.sessions.values, by: \.parent)
    func node(_ session: Session) -> SessionNode {
        let children = (byParent[session.id] ?? []).sorted { $0.number < $1.number }
        return SessionNode(session: session, children: children.map(node))
    }
    let tops = Dictionary(grouping: byParent[nil] ?? [], by: \.origin)
    let all = byName(listing.workspaces).map { workspace in
        (workspace: workspace, tops: (tops[workspace.path] ?? []).sorted { $0.number > $1.number }.map(node))
    }
    return SessionGroups(
        workspaces: all.map { workspace, tops in
            WorkspaceSessions(
                workspace: workspace,
                drafts: drafts.reversed().filter { $0.form.workspaceID == workspace.id }.map(\.id),
                sessions: tops.filter { !$0.session.archived })
        },
        archived: all.map { workspace, tops in
            WorkspaceSessions(workspace: workspace, drafts: [], sessions: tops.filter(\.session.archived))
        }.filter { !$0.sessions.isEmpty })
}

// SessionMark is the status shown beside a session's title.
public enum SessionMark: Equatable, Sendable {
    case waiting, running, unread, background, idle, archived

    // calls is whether the mark calls for the user.
    public var calls: Bool { self == .waiting || self == .unread }
}

// Waiting and running take precedence over unread, except in the archive.
public func sessionMark(_ session: Session, unread: Bool) -> SessionMark {
    if session.archived { return unread ? .unread : .archived }
    return switch session.activity {
    case .waiting: .waiting
    case .running: .running
    case _ where unread: .unread
    case .background: .background
    case .idle, .parked: .idle
    }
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
// or draft it selects.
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
// session followed by the sessions beneath it. A family is closed until the
// user opens it, and a closed family still shows each session beneath it that
// needs attention, with the sessions between.
public func sidebarEntries(
    _ nodes: [SessionNode], in group: SidebarGroup, open: Set<SidebarRow>
) -> [SidebarEntry] {
    func entries(_ node: SessionNode, depth: Int) -> [SidebarEntry] {
        let row = SidebarRow(group: group, session: node.session.id)
        let entry = SidebarEntry(row: row, session: node.session, hasChildren: !node.children.isEmpty, depth: depth)
        let shown = open.contains(row) ? node.children : node.children.filter(\.needsAttention)
        return [entry] + shown.flatMap { entries($0, depth: depth + 1) }
    }
    return nodes.flatMap { entries($0, depth: 0) }
}

// activeSessions is the sessions Active lists: the top-level ones that are
// neither parked nor archived, or above such a session, and beneath them each
// child that is neither parked nor archived or needs attention, with the
// sessions above it.
public func activeSessions(_ nodes: [SessionNode]) -> [SessionNode] {
    func shown(_ node: SessionNode) -> SessionNode {
        SessionNode(
            session: node.session, children: node.children.filter { $0.active || $0.needsAttention }.map(shown))
    }
    return nodes.filter(\.active).map(shown)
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
// each open workspace's drafts and then its sessions as sidebarEntries shows
// them.
public func sidebarOrder(
    _ groups: SessionGroups, section: SidebarSection, collapsed: Set<SidebarGroup>, open: Set<SidebarRow> = []
) -> [SidebarRow] {
    shownGroups(groups, in: section).flatMap { shown -> [SidebarRow] in
        guard !collapsed.contains(shown.group) else { return [] }
        return shown.drafts.map { SidebarRow(group: shown.group, item: .newSession($0)) }
            + sidebarEntries(shown.sessions, in: shown.group, open: open).map(\.row)
    }
}
