// SessionNode is a shown session with the shown sessions beneath it.
// children is nil for a session without any.
public struct SessionNode: Sendable, Equatable, Identifiable {
    public let session: Session
    public let children: [SessionNode]?
    public var id: String { session.id }
}

// sidebarTree is a workspace's sessions as trees: its top-level sessions that
// are not archived, pinned ones first and then the others, each newest first,
// then its archived top-level sessions newest first, and each session's
// children oldest first beneath it, archived or not. Hidden sessions do not
// show. A shown session's parent is shown, since destroying acts on whole
// families.
public func sidebarTree(_ listing: Listing, workspace: String, hidden: Set<String>) -> [SessionNode] {
    let shown = (listing.order[workspace] ?? []).compactMap { listing.sessions[$0] }.filter {
        !hidden.contains($0.id)
    }
    let byParent = Dictionary(grouping: shown) { $0.parentID ?? "" }
    func node(_ session: Session) -> SessionNode {
        SessionNode(session: session, children: byParent[session.id]?.map(node))
    }
    let top = (byParent[""] ?? []).reversed()
    let current = top.filter { !$0.archived }
    return (current.filter(\.pinned) + current.filter { !$0.pinned } + top.filter(\.archived)).map(node)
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

// SidebarSection is a workspace the sidebar lists and its trees, which are
// empty for a workspace with no sessions.
public struct SidebarSection: Sendable, Equatable, Identifiable {
    public let workspace: Workspace
    public let sessions: [SessionNode]
    public var id: String { workspace.id }
}

// sidebar lists every workspace that is not hidden, by name, with its trees.
// hidden holds the workspaces and sessions that do not show.
public func sidebar(_ listing: Listing, hidden: Set<String>) -> [SidebarSection] {
    byName(listing.workspaces.filter { !hidden.contains($0.id) }).map {
        SidebarSection(workspace: $0, sessions: sidebarTree(listing, workspace: $0.id, hidden: hidden))
    }
}

// sidebarOrder is the IDs of the sessions the sidebar shows, from top to
// bottom: each section's trees in order, without the children of a collapsed
// session.
public func sidebarOrder(_ listing: Listing, collapsed: Set<String>, hidden: Set<String>) -> [String] {
    func visible(_ nodes: [SessionNode]) -> [String] {
        nodes.flatMap { [$0.id] + (collapsed.contains($0.id) ? [] : visible($0.children ?? [])) }
    }
    return sidebar(listing, hidden: hidden).flatMap { visible($0.sessions) }
}
