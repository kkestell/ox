import Foundation

// PaneTab is what a tab in the Mac's detail shows: the selected session's chat,
// or a file opened from it, by path.
public enum PaneTab: Hashable, Sendable {
    case chat
    case file(String)
}

// TabGroup is a row of tabs, one of them shown beneath it.
public struct TabGroup: Equatable, Identifiable, Sendable {
    public let id: Int
    public fileprivate(set) var tabs: [PaneTab]
    public fileprivate(set) var selected: PaneTab
}

// SplitEdge is the side of a group a dragged tab splits off to.
public enum SplitEdge: Sendable {
    case leading, trailing, top, bottom
}

// Panes lays out the Mac detail's tabs: groups of tabs, split side by side or
// one above another, nested. The chat is always in a group. A group left
// without tabs goes, a split left with one pane gives way to it, and a split
// inside another along the same axis joins it.
public struct Panes: Equatable, Sendable {
    public indirect enum Node: Equatable, Sendable, Identifiable {
        case group(TabGroup)
        case split(Split)

        public var id: Int {
            switch self {
            case .group(let group): group.id
            case .split(let split): split.id
            }
        }
    }

    // Split lays out its children in a row, or a column when vertical, each
    // given its fraction of the length.
    public struct Split: Equatable, Sendable {
        public let id: Int
        public let vertical: Bool
        public fileprivate(set) var children: [Node]
        public fileprivate(set) var fractions: [Double]
    }

    public private(set) var root: Node = .group(TabGroup(id: 0, tabs: [.chat], selected: .chat))
    // active is the group a newly opened tab joins: the one whose tab was
    // last selected or dropped.
    public private(set) var active = 0
    // nextID numbers groups and splits alike, so a node's ID is unique.
    private var nextID = 1

    public init() {}

    // groups are the groups in order, leading and top first.
    public var groups: [TabGroup] {
        func collect(_ node: Node) -> [TabGroup] {
            switch node {
            case .group(let group): [group]
            case .split(let split): split.children.flatMap(collect)
            }
        }
        return collect(root)
    }

    // activeTab is the tab the active group shows.
    public var activeTab: PaneTab {
        groups.first { $0.id == active }!.selected
    }

    // select shows an open tab and makes its group active.
    public mutating func select(_ tab: PaneTab) {
        guard let group = groups.first(where: { $0.tabs.contains(tab) }) else { return }
        update(group.id) { $0.selected = tab }
        active = group.id
    }

    // selectAdjacent shows the tab offset from the one the active group
    // shows, wrapping around its ends.
    public mutating func selectAdjacent(_ offset: Int) {
        let group = groups.first { $0.id == active }!
        let i = group.tabs.firstIndex(of: group.selected)! + offset
        select(group.tabs[(i % group.tabs.count + group.tabs.count) % group.tabs.count])
    }

    // open selects the tab, or, when it is not open, adds it to the active
    // group after the tab that group shows.
    mutating func open(_ tab: PaneTab) {
        if !groups.contains(where: { $0.tabs.contains(tab) }) {
            update(active) { group in
                group.tabs.insert(tab, at: group.tabs.firstIndex(of: group.selected)! + 1)
            }
        }
        select(tab)
    }

    // close removes a file's tab. Its group then shows the tab that took its
    // place, or else the one before it.
    mutating func close(_ tab: PaneTab) {
        guard tab != .chat else { return }
        take(tab)
        prune()
    }

    // move puts the tab in the group at index, counted among the group's
    // tabs before the move, and selects it there. Like split, it does nothing
    // for a group no longer in the panes, which a drop can name.
    public mutating func move(_ tab: PaneTab, to group: Int, at index: Int) {
        guard let source = groups.first(where: { $0.tabs.contains(tab) }), groups.contains(where: { $0.id == group })
        else { return }
        var index = index
        if source.id == group, let from = source.tabs.firstIndex(of: tab), from < index { index -= 1 }
        take(tab)
        update(group) { $0.tabs.insert(tab, at: min(index, $0.tabs.count)) }
        select(tab)
        prune()
    }

    // split moves the tab into a new group at the edge of a group, halving
    // the room that group had. A group's only tab cannot split from it.
    public mutating func split(_ tab: PaneTab, beside group: Int, at edge: SplitEdge) {
        guard let source = groups.first(where: { $0.tabs.contains(tab) }), groups.contains(where: { $0.id == group }),
              source.id != group || source.tabs.count > 1 else { return }
        take(tab)
        let new = TabGroup(id: nextID, tabs: [tab], selected: tab)
        root = Self.inserting(.group(new), beside: group, at: edge, splitID: nextID + 1, in: root)
        nextID += 2
        active = new.id
        prune()
    }

    // resize sets a split's fractions, which sum to one.
    public mutating func resize(_ split: Int, _ fractions: [Double]) {
        func visit(_ node: inout Node) {
            guard case .split(var s) = node else { return }
            if s.id == split { s.fractions = fractions }
            for i in s.children.indices { visit(&s.children[i]) }
            node = .split(s)
        }
        visit(&root)
    }

    // take removes the tab from its group, which may be left empty.
    private mutating func take(_ tab: PaneTab) {
        guard let source = groups.first(where: { $0.tabs.contains(tab) }) else { return }
        update(source.id) { group in
            let i = group.tabs.firstIndex(of: tab)!
            group.tabs.remove(at: i)
            if group.selected == tab, !group.tabs.isEmpty { group.selected = group.tabs[min(i, group.tabs.count - 1)] }
        }
    }

    private mutating func update(_ id: Int, _ change: (inout TabGroup) -> Void) {
        Self.update(&root, id, change)
    }

    private static func update(_ node: inout Node, _ id: Int, _ change: (inout TabGroup) -> Void) {
        switch node {
        case .group(var group) where group.id == id:
            change(&group)
            node = .group(group)
        case .group:
            break
        case .split(var split):
            for i in split.children.indices { update(&split.children[i], id, change) }
            node = .split(split)
        }
    }

    // inserting puts new at the edge of the group with the ID: into the split
    // holding the group when it runs along the edge's axis, or else into a new
    // split, with splitID, in the group's place.
    private static func inserting(_ new: Node, beside id: Int, at edge: SplitEdge, splitID: Int, in node: Node) -> Node {
        let vertical = edge == .top || edge == .bottom
        let after = edge == .trailing || edge == .bottom
        switch node {
        case .group(let group) where group.id == id:
            return .split(Split(id: splitID, vertical: vertical, children: after ? [node, new] : [new, node], fractions: [0.5, 0.5]))
        case .group:
            return node
        case .split(var split):
            if split.vertical == vertical, let i = split.children.firstIndex(where: { $0.id == id }) {
                let half = split.fractions[i] / 2
                split.fractions[i] = half
                split.children.insert(new, at: after ? i + 1 : i)
                split.fractions.insert(half, at: after ? i + 1 : i)
            } else {
                split.children = split.children.map { inserting(new, beside: id, at: edge, splitID: splitID, in: $0) }
            }
            return .split(split)
        }
    }

    // prune drops empty groups and the splits they leave with one pane, joins
    // a split to its parent along the same axis, and keeps active naming a
    // group.
    private mutating func prune() {
        root = Self.pruned(root)!
        if !groups.contains(where: { $0.id == active }) { active = groups[0].id }
    }

    private static func pruned(_ node: Node) -> Node? {
        guard case .split(var split) = node else {
            if case .group(let group) = node, group.tabs.isEmpty { return nil }
            return node
        }
        var children: [Node] = []
        var fractions: [Double] = []
        for (child, fraction) in zip(split.children, split.fractions) {
            switch pruned(child) {
            case nil:
                continue
            case .split(let inner) where inner.vertical == split.vertical:
                children += inner.children
                fractions += inner.fractions.map { $0 * fraction }
            case let child?:
                children.append(child)
                fractions.append(fraction)
            }
        }
        guard children.count > 1 else { return children.first }
        let total = fractions.reduce(0, +)
        split.children = children
        split.fractions = fractions.map { $0 / total }
        return .split(split)
    }
}
