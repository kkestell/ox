// SessionNode is a shown session with the shown sessions beneath it.
// children is nil for a session without any.
public struct SessionNode: Sendable, Equatable, Identifiable {
    public let session: Session
    public let children: [SessionNode]?
    public var id: String { session.id }
}

// sidebarTree is a workspace's shown sessions as trees, in oxd's order:
// pinned top-level sessions and then the others, each newest first, and each
// session's children oldest first beneath it. Archived sessions show only
// with showArchived, and hidden sessions never do. A shown session's parent is
// shown, since archiving and destroying act on whole families.
public func sidebarTree(
    _ listing: Listing, workspace: String, showArchived: Bool, hidden: Set<String>
) -> [SessionNode] {
    let shown = (listing.order[workspace] ?? []).compactMap { listing.sessions[$0] }.filter {
        (showArchived || !$0.archived) && !hidden.contains($0.id)
    }
    let byParent = Dictionary(grouping: shown) { $0.parentID ?? "" }
    func node(_ session: Session) -> SessionNode {
        SessionNode(session: session, children: byParent[session.id]?.map(node))
    }
    let top = (byParent[""] ?? []).reversed()
    return (top.filter(\.pinned) + top.filter { !$0.pinned }).map(node)
}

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

// SidebarSection is a workspace the sidebar shows sessions in, and its trees.
public struct SidebarSection: Sendable, Equatable, Identifiable {
    public let workspace: Workspace
    public let sessions: [SessionNode]
    public var id: String { workspace.id }
}

// Sidebar is what the sidebar lists, each part by name: the workspaces that
// show a session, and then the empty ones, which show only their names.
public struct Sidebar: Sendable, Equatable {
    public let sections: [SidebarSection]
    public let empty: [Workspace]
}

// sidebar lays out the workspaces that are not hidden. showArchived holds the
// workspaces whose archived sessions show, and hidden the workspaces and
// sessions that do not show.
public func sidebar(_ listing: Listing, showArchived: Set<String>, hidden: Set<String>) -> Sidebar {
    var sections: [SidebarSection] = []
    var empty: [Workspace] = []
    for workspace in byName(listing.workspaces.filter { !hidden.contains($0.id) }) {
        let sessions = sidebarTree(
            listing, workspace: workspace.id, showArchived: showArchived.contains(workspace.id), hidden: hidden)
        if sessions.isEmpty {
            empty.append(workspace)
        } else {
            sections.append(SidebarSection(workspace: workspace, sessions: sessions))
        }
    }
    return Sidebar(sections: sections, empty: empty)
}

// sidebarOrder is the IDs of the sessions the sidebar shows, from top to
// bottom: each section's trees in order, without the children of a collapsed
// session.
public func sidebarOrder(
    _ listing: Listing, collapsed: Set<String>, showArchived: Set<String>, hidden: Set<String>
) -> [String] {
    func visible(_ nodes: [SessionNode]) -> [String] {
        nodes.flatMap { [$0.id] + (collapsed.contains($0.id) ? [] : visible($0.children ?? [])) }
    }
    return sidebar(listing, showArchived: showArchived, hidden: hidden).sections.flatMap { visible($0.sessions) }
}
