#if os(macOS)
import OxKit
import SwiftUI

// PanesView lays out the Mac detail's tabs as the store's panes arrange them:
// groups of tabs, each with its tab bar above the tab it shows, in splits
// whose dividers resize them. Dragging a tab onto a tab bar moves it there;
// onto a group's middle, to the end of that group; onto a group's edge, into
// a new group split off at that edge. While only the chat is open, it shows
// alone, without a tab bar.
struct PanesView<Chat: View>: View {
    let store: Store
    @ViewBuilder let chat: () -> Chat
    @State private var drag: TabDrag?
    @State private var frames = PaneFrames()

    var body: some View {
        let panes = store.panes
        NodeView(node: panes.root, context: context(panes))
            .background { ClickMonitor(click: activate) }
            .coordinateSpace(.named(PaneFrames.space))
            .onPreferenceChange(PaneFrames.self) { frames = $0 }
            .overlay(alignment: .topLeading) { dragOverlay }
            // A tab whose view went away mid-drag never ends its drag.
            .onChange(of: panes) { drag = nil }
    }

    private func context(_ panes: Panes) -> PaneContext {
        PaneContext(
            store: store, chat: { AnyView(chat()) },
            tabBars: panes.groups.count > 1 || panes.groups[0].tabs.count > 1,
            active: panes.active,
            onDrag: { tab, location in drag = location.map { TabDrag(tab: tab, location: $0) } },
            onDrop: { tab, location in
                if let target = target(tab, at: location) { drop(tab, on: target) }
                drag = nil
            })
    }

    // activate makes the group clicked in the one ⌘W and the tab commands
    // act on, and the one files open in.
    private func activate(at point: CGPoint) {
        let clicked = [frames.contents, frames.bars].joined().first { $0.value.contains(point) }?.key
        guard let clicked, clicked != store.panes.active,
              let group = store.panes.groups.first(where: { $0.id == clicked }) else { return }
        store.panes.select(group.selected)
    }

    // dragOverlay marks where the dragged tab would land and follows the
    // pointer with the tab's name.
    @ViewBuilder private var dragOverlay: some View {
        if let drag {
            ZStack(alignment: .topLeading) {
                if let rect = target(drag.tab, at: drag.location).map(frames.rect) {
                    RoundedRectangle(cornerRadius: 6)
                        .fill(Color.accentColor.opacity(0.18))
                        .strokeBorder(Color.accentColor.opacity(0.6))
                        .frame(width: rect.width, height: rect.height)
                        .offset(x: rect.minX, y: rect.minY)
                }
                TabLabel(tab: drag.tab)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(.regularMaterial, in: .rect(cornerRadius: 6))
                    .shadow(radius: 4)
                    .offset(x: drag.location.x + 8, y: drag.location.y + 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .allowsHitTesting(false)
        }
    }

    // target is where a tab dropped at location lands, nil where it would
    // change nothing.
    private func target(_ tab: PaneTab, at location: CGPoint) -> DropTarget? {
        let groups = store.panes.groups
        guard let source = groups.first(where: { $0.tabs.contains(tab) }) else { return nil }
        if let bar = frames.bars.first(where: { $0.value.contains(location) }),
           let group = groups.first(where: { $0.id == bar.key }) {
            let index = group.tabs.filter { frames.tabs[$0].map { $0.midX < location.x } ?? false }.count
            return .tabs(group: group.id, index: index)
        }
        guard let content = frames.contents.first(where: { $0.value.contains(location) }) else { return nil }
        let (id, rect) = (content.key, content.value)
        let x = (location.x - rect.minX) / rect.width
        let y = (location.y - rect.minY) / rect.height
        let edges: [(SplitEdge, CGFloat)] = [(.leading, x), (.trailing, 1 - x), (.top, y), (.bottom, 1 - y)]
        let (edge, distance) = edges.min { $0.1 < $1.1 }!
        let alone = source.id == id && source.tabs.count == 1
        if distance < 0.25 { return alone ? nil : .split(group: id, edge) }
        return source.id == id ? nil : .group(id)
    }

    private func drop(_ tab: PaneTab, on target: DropTarget) {
        switch target {
        case .tabs(let group, let index):
            store.panes.move(tab, to: group, at: index)
        case .group(let group):
            store.panes.move(tab, to: group, at: .max)
        case .split(let group, let edge):
            store.panes.split(tab, beside: group, at: edge)
        }
    }
}

// TabDrag is a tab being dragged and the pointer's location in the panes.
private struct TabDrag {
    let tab: PaneTab
    let location: CGPoint
}

// DropTarget is where a dragged tab lands: among a group's tabs at an index,
// at the end of a group, or split off at a group's edge.
private enum DropTarget {
    case tabs(group: Int, index: Int)
    case group(Int)
    case split(group: Int, SplitEdge)
}

// PaneFrames are the frames, in the panes' coordinate space, of each group's
// tab bar and content and of each tab, which a drag's location is tested
// against.
private struct PaneFrames: PreferenceKey, Equatable {
    static let space = "panes"
    static let defaultValue = PaneFrames()

    var bars: [Int: CGRect] = [:]
    var contents: [Int: CGRect] = [:]
    var tabs: [PaneTab: CGRect] = [:]

    static func reduce(value: inout PaneFrames, nextValue: () -> PaneFrames) {
        let next = nextValue()
        value.bars.merge(next.bars) { $1 }
        value.contents.merge(next.contents) { $1 }
        value.tabs.merge(next.tabs) { $1 }
    }

    // rect is the area a drop target marks: the tab bar, the whole group, or
    // the half of it at the edge.
    func rect(_ target: DropTarget) -> CGRect {
        switch target {
        case .tabs(let group, _):
            return bars[group] ?? .zero
        case .group(let group):
            return contents[group] ?? .zero
        case .split(let group, let edge):
            let rect = contents[group] ?? .zero
            switch edge {
            case .leading: return rect.divided(atDistance: rect.width / 2, from: .minXEdge).slice
            case .trailing: return rect.divided(atDistance: rect.width / 2, from: .maxXEdge).slice
            case .top: return rect.divided(atDistance: rect.height / 2, from: .minYEdge).slice
            case .bottom: return rect.divided(atDistance: rect.height / 2, from: .maxYEdge).slice
            }
        }
    }
}

// PaneContext is what every pane needs from PanesView.
private struct PaneContext {
    let store: Store
    let chat: () -> AnyView
    // tabBars is whether groups show their tab bars: whenever more than the
    // chat is open.
    let tabBars: Bool
    let active: Int
    // onDrag reports the dragged tab's location, nil once its drag ends or
    // is cancelled.
    let onDrag: (PaneTab, CGPoint?) -> Void
    let onDrop: (PaneTab, CGPoint) -> Void
}

// ClickMonitor reports each click in its window that lands within it, at a
// point in its own coordinates from its top left, and leaves the click to
// the views it lands on.
private struct ClickMonitor: NSViewRepresentable {
    let click: (CGPoint) -> Void

    func makeNSView(context: Context) -> MonitorView { MonitorView() }

    func updateNSView(_ view: MonitorView, context: Context) { view.click = click }

    final class MonitorView: NSView {
        var click: (CGPoint) -> Void = { _ in }
        private var monitor: Any?

        override var isFlipped: Bool { true }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
                MainActor.assumeIsolated {
                    guard let self, event.window === self.window else { return }
                    let point = self.convert(event.locationInWindow, from: nil)
                    if self.bounds.contains(point) { self.click(point) }
                }
                return event
            }
        }
    }
}

private struct NodeView: View {
    let node: Panes.Node
    let context: PaneContext

    var body: some View {
        switch node {
        case .group(let group): GroupView(group: group, context: context)
        case .split(let split): SplitView(split: split, context: context)
        }
    }
}

// SplitView lays out a split's children at their fractions of its length,
// with a divider between each two that resizes them.
private struct SplitView: View {
    let split: Panes.Split
    let context: PaneContext
    // start is the fractions as a divider's drag began, until it ends or is
    // cancelled. Until the drag's first change is applied, they are the
    // split's own.
    @GestureState private var start: [Double]?

    private static let minimum: CGFloat = 160

    var body: some View {
        GeometryReader { proxy in
            let length = (split.vertical ? proxy.size.height : proxy.size.width) - CGFloat(split.children.count - 1)
            let layout = split.vertical ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
            layout {
                ForEach(Array(split.children.enumerated()), id: \.element.id) { i, child in
                    if i > 0 { divider(before: i, length: length) }
                    NodeView(node: child, context: context)
                        .frame(
                            width: split.vertical ? nil : length * split.fractions[i],
                            height: split.vertical ? length * split.fractions[i] : nil)
                }
            }
        }
    }

    // divider resizes the children on either side of it, each keeping at
    // least the minimum length.
    private func divider(before i: Int, length: CGFloat) -> some View {
        Divider()
            .overlay {
                Color.clear
                    .frame(width: split.vertical ? nil : 9, height: split.vertical ? 9 : nil)
                    .contentShape(Rectangle())
                    .pointerStyle(split.vertical ? .rowResize : .columnResize)
                    .gesture(
                        // The panes' space stays put as the divider moves.
                        DragGesture(minimumDistance: 1, coordinateSpace: .named(PaneFrames.space))
                            .updating($start) { _, start, _ in start = start ?? split.fractions }
                            .onChanged { value in
                                let start = start ?? split.fractions
                                let pair = start[i - 1] + start[i]
                                let least = min(Self.minimum / length, pair / 2)
                                let moved = (split.vertical ? value.translation.height : value.translation.width) / length
                                var fractions = start
                                fractions[i - 1] = min(max(start[i - 1] + moved, least), pair - least)
                                fractions[i] = pair - fractions[i - 1]
                                context.store.panes.resize(split.id, fractions)
                            })
            }
            .zIndex(1)
    }
}

// GroupView is a group's tab bar above the tab it shows.
private struct GroupView: View {
    let group: TabGroup
    let context: PaneContext

    var body: some View {
        VStack(spacing: 0) {
            if context.tabBars {
                TabBar(group: group, context: context)
                Divider()
            }
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background {
                    GeometryReader { proxy in
                        Color.clear.preference(
                            key: PaneFrames.self,
                            value: PaneFrames(contents: [group.id: proxy.frame(in: .named(PaneFrames.space))]))
                    }
                }
        }
    }

    @ViewBuilder private var content: some View {
        switch group.selected {
        case .chat: context.chat()
        case .file(let path): FileView(store: context.store, path: path).id(path)
        }
    }
}

// TabBar is a group's tabs in a row that scrolls sideways once they overflow.
// Clicking a tab shows it; a file's tab has a button that closes it.
private struct TabBar: View {
    let group: TabGroup
    let context: PaneContext

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                ForEach(group.tabs, id: \.self) { tab in
                    TabButton(
                        tab: tab, selected: tab == group.selected,
                        active: tab == group.selected && group.id == context.active, context: context)
                    Divider()
                }
            }
        }
        .scrollIndicators(.never)
        .frame(height: 30)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.bar)
        .background {
            GeometryReader { proxy in
                Color.clear.preference(
                    key: PaneFrames.self, value: PaneFrames(bars: [group.id: proxy.frame(in: .named(PaneFrames.space))]))
            }
        }
    }
}

private struct TabButton: View {
    let tab: PaneTab
    let selected: Bool
    // active is whether this is the tab of the group a file opens in.
    let active: Bool
    let context: PaneContext
    @State private var hovering = false
    // dragLocation is where the tab is being dragged, nil once the drag ends
    // or is cancelled.
    @GestureState private var dragLocation: CGPoint?

    var body: some View {
        HStack(spacing: 6) {
            TabLabel(tab: tab)
                .foregroundStyle(selected ? .primary : .secondary)
            if case .file(let path) = tab {
                Button {
                    context.store.closeFile(path)
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .frame(width: 16, height: 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .opacity(selected || hovering ? 1 : 0)
                .help("Close")
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, tab == .chat ? 12 : 6)
        .frame(maxHeight: .infinity)
        .background(selected ? Color.primary.opacity(0.07) : .clear)
        .overlay(alignment: .top) {
            if active { Rectangle().fill(Color.accentColor).frame(height: 2) }
        }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture { context.store.panes.select(tab) }
        .gesture(
            DragGesture(minimumDistance: 4, coordinateSpace: .named(PaneFrames.space))
                .updating($dragLocation) { value, location, _ in location = value.location }
                .onEnded { context.onDrop(tab, $0.location) })
        .onChange(of: dragLocation) { context.onDrag(tab, dragLocation) }
        .background {
            GeometryReader { proxy in
                Color.clear.preference(
                    key: PaneFrames.self, value: PaneFrames(tabs: [tab: proxy.frame(in: .named(PaneFrames.space))]))
            }
        }
        .help(tabHelp)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(TabLabel.title(tab))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { context.store.panes.select(tab) }
    }

    private var tabHelp: String {
        if case .file(let path) = tab { path } else { "Chat" }
    }
}

// TabLabel is a tab's icon and name: the chat's, or a file's name.
private struct TabLabel: View {
    let tab: PaneTab

    var body: some View {
        Label(Self.title(tab), systemImage: tab == .chat ? "bubble.left" : "doc")
            .labelStyle(.titleAndIcon)
            .lineLimit(1)
            .font(.callout)
    }

    static func title(_ tab: PaneTab) -> String {
        switch tab {
        case .chat: "Chat"
        case .file(let path): URL(filePath: path).lastPathComponent
        }
    }
}
#endif
