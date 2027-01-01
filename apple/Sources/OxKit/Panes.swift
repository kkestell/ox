import Foundation

// How the Mac arranges the files opened beside a session's chat: tabs in panes, split side by side or
// one above another, nested. `web/src/web/tabs.ts` is the web client's.

/// A row of tabs, each the path of a file, with the file it shows beneath it.
public struct Pane: Sendable, Equatable, Identifiable {
    public let id: Int
    public fileprivate(set) var tabs: [String]
    public fileprivate(set) var shown: String
    /// The file whose tab the next one opened in the pane replaces, if any.
    public fileprivate(set) var ephemeral: String?
}

/// A time that the user went to some lines of a file.
public struct Visit: Sendable, Equatable {
    public let lines: Lines
    /// New for each, as the user can go to the same lines again.
    public let id: Int

    public init(lines: Lines, id: Int = 0) {
        self.lines = lines
        self.id = id
    }
}

/// A time that the user had a file's view find something.
public struct FileFind: Sendable, Equatable {
    public enum Action: Sendable {
        case start, next, previous, useSelection, jumpToSelection
    }

    public let path: String
    public let action: Action
    /// New for each.
    public let id: Int

    public init(path: String, action: Action, id: Int) {
        (self.path, self.action, self.id) = (path, action, id)
    }
}

/// Where a dragged tab lands.
public enum TabTarget: Sendable, Equatable {
    public enum Edge: Sendable, CaseIterable {
        case left, right, top, bottom
    }

    /// Among a pane's tabs, before the one now at the index.
    case tabs(pane: Int, index: Int)
    /// At the end of a pane's tabs.
    case pane(Int)
    /// In a new pane, which takes half of the pane's room at that edge.
    case split(pane: Int, Edge)
}

/// The panes of a session, right of its chat, and none with no file open. A pane without tabs goes, and
/// a split with one child gives way to it. A split never holds another along its own axis.
public struct Panes: Sendable, Equatable {
    fileprivate indirect enum Node: Sendable, Equatable {
        case pane(Pane)
        case split(Split)
    }

    /// Children in a row or, if vertical, a column.
    fileprivate struct Split: Sendable, Equatable {
        let id: Int
        let vertical: Bool
        /// The share of the length each child has. They sum to one.
        var children: [(node: Node, share: Double)]

        static func == (a: Split, b: Split) -> Bool {
            a.id == b.id && a.vertical == b.vertical && a.children.elementsEqual(b.children, by: ==)
        }
    }

    private var root: Node?
    /// The pane last clicked or focused, which files open in.
    public private(set) var active = 0
    /// Panes and splits share their IDs.
    private var nextID = 0
    /// The share of the width the chat has while a file is open.
    private var chatShare = 0.5
    /// The open Markdown files that show their source, not a preview.
    public private(set) var asSource: Set<String> = []
    /// The lines that the open files show, by path.
    public private(set) var visits: [String: Visit] = [:]
    private var nextVisit = 0
    /// Whether the user has used the chat since the active pane.
    private var inChat = false
    /// What the user last had a file's view find, which the view does once.
    public private(set) var find: FileFind?

    public init() {}

    /// From left to right and top to bottom.
    public var panes: [Pane] {
        func collect(_ node: Node) -> [Pane] {
            switch node {
            case .pane(let pane): [pane]
            case .split(let split): split.children.flatMap { collect($0.node) }
            }
        }
        return root.map(collect) ?? []
    }

    /// The files with a tab.
    public var files: [String] { panes.flatMap(\.tabs) }

    /// Nil only with no file open.
    public var activePane: Pane? { panes.first { $0.id == active } }

    /// Whether the file is the one its pane shows.
    public func shows(_ path: String) -> Bool { panes.contains { $0.shown == path } }

    fileprivate func pane(of path: String) -> Pane? { panes.first { $0.tabs.contains(path) } }

    /// The file the user last used, unless they have used the chat since.
    public var fileInUse: String? { inChat ? nil : activePane?.shown }

    /// Notes that the user uses the pane, or the chat if nil.
    public mutating func use(_ pane: Int?) {
        inChat = pane == nil
        if let pane, panes.contains(where: { $0.id == pane }) { active = pane }
    }

    /// Has the view of an open file find, for which Markdown shows its source.
    public mutating func find(_ action: FileFind.Action, in path: String) {
        find = FileFind(path: path, action: action, id: nextVisit)
        nextVisit += 1
        if isMarkdown(path) { asSource.insert(path) }
    }

    /// Shows an open file, and makes its pane the active one.
    public mutating func show(_ path: String) {
        guard let pane = pane(of: path) else { return }
        update(pane.id) { $0.shown = path }
        use(pane.id)
    }

    /// Shows the tab that many places from the one the active pane shows, around its ends.
    public mutating func showAdjacent(_ offset: Int) {
        guard let pane = activePane else { return }
        let tabs = pane.tabs
        let place = tabs.firstIndex(of: pane.shown)! + offset
        show(tabs[(place % tabs.count + tabs.count) % tabs.count])
    }

    /// Shows the file, at the lines if there are some, for which Markdown shows its source. One without
    /// a tab gets an ephemeral one in the active pane, in place of the ephemeral tab there or else after
    /// the tab shown.
    public mutating func open(_ path: String, at lines: Lines? = nil) {
        if let pane = activePane {
            if self.pane(of: path) == nil {
                if let old = pane.ephemeral { forget(old) }
                update(active) {
                    if let old = $0.ephemeral {
                        $0.tabs[$0.tabs.firstIndex(of: old)!] = path
                    } else {
                        $0.tabs.insert(path, at: $0.tabs.firstIndex(of: $0.shown)! + 1)
                    }
                    $0.ephemeral = path
                }
            }
        } else {
            active = nextID
            root = .pane(Pane(id: nextID, tabs: [path], shown: path, ephemeral: path))
            nextID += 1
        }
        show(path)
        visits[path] = lines.map { Visit(lines: $0, id: nextVisit) }
        nextVisit += 1
        if lines != nil, isMarkdown(path) { asSource.insert(path) }
    }

    /// Has the file open anew the next time.
    private mutating func forget(_ path: String) {
        asSource.remove(path)
        visits[path] = nil
        if find?.path == path { find = nil }
    }

    /// Makes the file's tab one that opening another doesn't replace.
    public mutating func keep(_ path: String) {
        guard let pane = pane(of: path), pane.ephemeral == path else { return }
        update(pane.id) { $0.ephemeral = nil }
    }

    /// Closes the file's tab. Its pane shows the tab that takes its place, or else the one before.
    public mutating func close(_ path: String) {
        keep(path)
        forget(path)
        take(path)
        prune()
    }

    /// Shows the source of an open Markdown file, or its preview again.
    public mutating func toggleSource(_ path: String) {
        if asSource.remove(path) == nil { asSource.insert(path) }
        // The source is a new view the next time.
        if find?.path == path { find = nil }
    }

    /// Moves a dragged tab, shows it, and keeps it. A target whose pane is gone changes nothing.
    public mutating func drop(_ tab: String, on target: TabTarget) {
        let id = switch target {
        case .tabs(let pane, _), .pane(let pane), .split(let pane, _): pane
        }
        guard let source = pane(of: tab), let pane = panes.first(where: { $0.id == id }) else { return }
        keep(tab)
        switch target {
        case .tabs(_, let index):
            let before = source.id == id ? pane.tabs.prefix(index).count { $0 == tab } : 0
            take(tab)
            update(id) { $0.tabs.insert(tab, at: index - before) }
        case .pane:
            take(tab)
            update(id) { $0.tabs.append(tab) }
        case .split(_, let edge):
            take(tab)
            let new = Pane(id: nextID, tabs: [tab], shown: tab)
            root = Self.splitting(root!, id, at: edge, with: new, splitID: nextID + 1)
            nextID += 2
        }
        show(tab)
        prune()
    }

    /// Removes the tab from its pane, which can be left empty.
    private mutating func take(_ tab: String) {
        guard let pane = pane(of: tab) else { return }
        update(pane.id) {
            let place = $0.tabs.firstIndex(of: tab)!
            $0.tabs.remove(at: place)
            if $0.shown == tab, let next = $0.tabs.indices.contains(place) ? $0.tabs[place] : $0.tabs.last {
                $0.shown = next
            }
        }
    }

    private mutating func update(_ id: Int, _ change: (inout Pane) -> Void) {
        func visit(_ node: inout Node) {
            switch node {
            case .pane(var pane):
                guard pane.id == id else { return }
                change(&pane)
                node = .pane(pane)
            case .split(var split):
                for index in split.children.indices { visit(&split.children[index].node) }
                node = .split(split)
            }
        }
        if root != nil { visit(&root!) }
    }

    /// `node` with `new` at the edge of the pane with the ID.
    private static func splitting(_ node: Node, _ id: Int, at edge: TabTarget.Edge, with new: Pane, splitID: Int) -> Node {
        switch node {
        case .pane(let pane):
            guard pane.id == id else { return node }
            let both = edge == .left || edge == .top ? [.pane(new), node] : [node, .pane(new)]
            return .split(Split(id: splitID, vertical: edge == .top || edge == .bottom, children: both.map { ($0, 0.5) }))
        case .split(var split):
            split.children = split.children.map {
                (splitting($0.node, id, at: edge, with: new, splitID: splitID), $0.share)
            }
            return .split(split)
        }
    }

    /// Restores what `Panes` says of its nodes. If the active pane goes, the one before it, or else the
    /// first, becomes active.
    private mutating func prune() {
        let before = panes
        root = root.flatMap(Self.pruned)
        guard !panes.contains(where: { $0.id == active }), let first = panes.first else { return }
        let left = before.prefix { $0.id != active }.last { !$0.tabs.isEmpty }
        active = left?.id ?? first.id
    }

    private static func pruned(_ node: Node) -> Node? {
        switch node {
        case .pane(let pane): return pane.tabs.isEmpty ? nil : node
        case .split(var split):
            split.children = split.children.flatMap { child, share -> [(node: Node, share: Double)] in
                switch pruned(child) {
                case nil: []
                case .split(let inner) where inner.vertical == split.vertical:
                    inner.children.map { ($0.node, $0.share * share) }
                case let node?: [(node, share)]
                }
            }
            guard split.children.count > 1 else { return split.children.first?.node }
            let total = split.children.map(\.share).reduce(0, +)
            for index in split.children.indices { split.children[index].share /= total }
            return .split(split)
        }
    }
}

/// Where the chat and the panes are in the room they have.
public struct PaneLayout: Sendable, Equatable {
    /// A line between two children of a split, or the chat and the panes, which the user drags to
    /// resize them.
    public struct Divider: Sendable, Equatable, Identifiable {
        public struct ID: Hashable, Sendable {
            /// Nil for the one beside the chat.
            let split: Int?
            /// That of the child after it.
            let index: Int
        }

        public let id: ID
        /// Whether it lies between panes one above another.
        public let vertical: Bool
        public let frame: CGRect
        /// Where the child before it begins.
        fileprivate let start: CGFloat
        /// Where it can go, leaving each child its least room, or what it has if that is less.
        fileprivate let range: ClosedRange<CGFloat>
        /// The length the split's children share.
        fileprivate let length: CGFloat
    }

    /// The chat is at the left, as tall as the room.
    public fileprivate(set) var chatWidth: CGFloat = 0
    /// By the pane's ID, without its bar.
    public fileprivate(set) var contents: [Int: CGRect] = [:]
    /// Each pane's bar of tabs, by its ID.
    public fileprivate(set) var bars: [Int: CGRect] = [:]
    public fileprivate(set) var dividers: [Divider] = []

    /// The room of the file's pane, less its bar.
    public func contents(of path: String, in panes: Panes) -> CGRect {
        panes.pane(of: path).flatMap { contents[$0.id] } ?? .zero
    }

    /// The pane at the point, by its ID.
    public func pane(at point: CGPoint) -> Int? {
        [contents, bars].joined().first { $0.value.contains(point) }?.key
    }

    /// The area to highlight for a target.
    public func area(of target: TabTarget) -> CGRect {
        switch target {
        case .tabs(let pane, _): return bars[pane] ?? .zero
        case .pane(let pane): return contents[pane] ?? .zero
        case .split(let pane, let edge):
            let frame = contents[pane] ?? .zero
            return switch edge {
            case .left: frame.divided(atDistance: frame.width / 2, from: .minXEdge).slice
            case .right: frame.divided(atDistance: frame.width / 2, from: .maxXEdge).slice
            case .top: frame.divided(atDistance: frame.height / 2, from: .minYEdge).slice
            case .bottom: frame.divided(atDistance: frame.height / 2, from: .maxYEdge).slice
            }
        }
    }
}

extension Panes {
    /// The least room a divider leaves a pane.
    private static let least = CGSize(width: 200, height: 160)
    private static let leastChat: CGFloat = 320
    private static let dividerWidth: CGFloat = 1

    /// The width of the chat beside files, of the length they share: its share, but its least width
    /// and that of a pane where both fit, and as much of less room as those are to each other.
    private func chatWidth(of length: CGFloat) -> CGFloat {
        let part = Self.leastChat / (Self.leastChat + Self.least.width)
        return max(min(Self.leastChat, length * part), min(length * chatShare, length - Self.least.width))
    }

    /// How the chat and the panes share `room`, each pane under a bar of that height.
    public func layout(in room: CGRect, bar: CGFloat) -> PaneLayout {
        var layout = PaneLayout()
        func place(_ node: Node, in frame: CGRect) {
            switch node {
            case .pane(let pane):
                (layout.bars[pane.id], layout.contents[pane.id]) = frame.divided(atDistance: bar, from: .minYEdge)
            case .split(let split):
                let vertical = split.vertical
                let whole = vertical ? frame.height : frame.width
                let length = max(0, whole - CGFloat(split.children.count - 1) * Self.dividerWidth)
                func least(_ index: Int) -> CGFloat {
                    let size = Self.least(split.children[index].node)
                    return vertical ? size.height : size.width
                }
                func part(from start: CGFloat, _ length: CGFloat) -> CGRect {
                    vertical
                        ? CGRect(x: frame.minX, y: start, width: frame.width, height: length)
                        : CGRect(x: start, y: frame.minY, width: length, height: frame.height)
                }
                var start = vertical ? frame.minY : frame.minX
                for (index, child) in split.children.enumerated() {
                    let own = length * child.share
                    place(child.node, in: part(from: start, own))
                    let end = start + own
                    guard split.children.indices.contains(index + 1) else { break }
                    let low = start + least(index)
                    let high = end + length * split.children[index + 1].share - least(index + 1)
                    layout.dividers.append(PaneLayout.Divider(
                        id: .init(split: split.id, index: index + 1), vertical: vertical,
                        frame: part(from: end, Self.dividerWidth), start: start,
                        range: min(low, end)...max(high, end), length: length))
                    start = end + Self.dividerWidth
                }
            }
        }
        guard let root else {
            layout.chatWidth = room.width
            return layout
        }
        let length = max(0, room.width - Self.dividerWidth)
        layout.chatWidth = chatWidth(of: length)
        let (_, rest) = room.divided(atDistance: layout.chatWidth, from: .minXEdge)
        let (divider, files) = rest.divided(atDistance: Self.dividerWidth, from: .minXEdge)
        let (low, high) = (room.minX + Self.leastChat, room.maxX - Self.dividerWidth - Self.least(root).width)
        layout.dividers.append(PaneLayout.Divider(
            id: .init(split: nil, index: 1), vertical: false, frame: divider, start: room.minX,
            range: min(low, divider.minX)...max(high, divider.minX), length: length))
        place(root, in: files)
        return layout
    }

    private static func least(_ node: Node) -> CGSize {
        guard case .split(let split) = node else { return least }
        let sizes = split.children.map { least($0.node) }
        let (widths, heights) = (sizes.map(\.width), sizes.map(\.height))
        return split.vertical
            ? CGSize(width: widths.max()!, height: heights.reduce(0, +))
            : CGSize(width: widths.reduce(0, +), height: heights.max()!)
    }

    /// Moves a divider of the layout as near to the point as the least sizes let it.
    public mutating func move(_ divider: PaneLayout.Divider, to point: CGPoint) {
        let wanted = divider.vertical ? point.y : point.x
        let end = min(max(wanted, divider.range.lowerBound), divider.range.upperBound)
        guard divider.length > 0 else { return }
        guard divider.id.split != nil else {
            chatShare = (end - divider.start) / divider.length
            return
        }
        func visit(_ node: inout Node) {
            guard case .split(var split) = node else { return }
            if split.id == divider.id.split {
                let index = divider.id.index
                let both = split.children[index - 1].share + split.children[index].share
                split.children[index - 1].share = (end - divider.start) / divider.length
                split.children[index].share = both - split.children[index - 1].share
            } else {
                for index in split.children.indices { visit(&split.children[index].node) }
            }
            node = .split(split)
        }
        if root != nil { visit(&root!) }
    }

    /// Where the tab lands if dropped at the point, or `nil` where that would change nothing. `tabs`
    /// are where the tabs are in the layout.
    public func target(of tab: String, at point: CGPoint, in layout: PaneLayout, tabs: [String: CGRect]) -> TabTarget? {
        guard let target = target(at: point, in: layout, tabs: tabs) else { return nil }
        var after = self
        after.drop(tab, on: target)
        return after.arrangement == arrangement ? nil : target
    }

    private func target(at point: CGPoint, in layout: PaneLayout, tabs: [String: CGRect]) -> TabTarget? {
        for pane in panes {
            if layout.bars[pane.id]?.contains(point) == true {
                return .tabs(pane: pane.id, index: pane.tabs.count { (tabs[$0]?.midX ?? .infinity) < point.x })
            }
            guard let frame = layout.contents[pane.id], frame.contains(point) else { continue }
            let x = (point.x - frame.minX) / frame.width
            let y = (point.y - frame.minY) / frame.height
            let edges: [(edge: TabTarget.Edge, distance: CGFloat)] = [(.left, x), (.right, 1 - x), (.top, y), (.bottom, 1 - y)]
            let nearest = edges.min { $0.distance < $1.distance }!
            return nearest.distance < 0.25 ? .split(pane: pane.id, nearest.edge) : .pane(pane.id)
        }
        return nil
    }

    /// Which tabs are where, whatever the sizes of their panes.
    private indirect enum Arrangement: Equatable {
        case tabs([String])
        case split(vertical: Bool, [Arrangement])
    }

    private var arrangement: Arrangement? {
        func of(_ node: Node) -> Arrangement {
            switch node {
            case .pane(let pane): .tabs(pane.tabs)
            case .split(let split): .split(vertical: split.vertical, split.children.map { of($0.node) })
            }
        }
        return root.map(of)
    }
}
