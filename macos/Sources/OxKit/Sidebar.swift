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

// sidebarOrder is the IDs of the sessions the sidebar shows, from top to
// bottom: each shown workspace's tree in order, without the children of a
// collapsed session. showArchived holds the workspaces whose archived
// sessions show, and hidden the workspaces and sessions that do not show.
public func sidebarOrder(
    _ listing: Listing, collapsed: Set<String>, showArchived: Set<String>, hidden: Set<String>
) -> [String] {
    func visible(_ nodes: [SessionNode]) -> [String] {
        nodes.flatMap { [$0.id] + (collapsed.contains($0.id) ? [] : visible($0.children ?? [])) }
    }
    return listing.workspaces.filter { !hidden.contains($0.id) }.flatMap {
        visible(sidebarTree(listing, workspace: $0.id, showArchived: showArchived.contains($0.id), hidden: hidden))
    }
}
