#if os(macOS)
import OxKit
import SwiftUI

// PanesView shows the selected draft, or the selected session's chat in a column
// of its own, and right of it the files opened, as the store's panes arrange
// them. Each pane has a bar of tabs over what the one it shows holds. With no
// file open, the chat has all the room.
//
// Every file's contents stay in place in one flat stack, sized as the layout says
// and hidden while another tab covers them. So the files keep their scroll
// positions and selections as tabs move.
struct PanesView: View {
    let store: Store
    @Environment(\.addWorkspace) private var addWorkspace

    var body: some View {
        GeometryReader { proxy in
            PanesHostingView(store: store, addWorkspace: addWorkspace, toolbar: proxy.safeAreaInsets.top)
                .ignoresSafeArea(.container, edges: .top)
        }
    }
}

// PanesHostingView keeps the window's safe area from the panes, as SwiftUI
// would stretch a bar's scroll view that touches it.
private struct PanesHostingView: NSViewRepresentable {
    let store: Store
    let addWorkspace: AddWorkspaceAction
    let toolbar: CGFloat

    func makeNSView(context: Context) -> NSHostingView<PaneStack> {
        let view = NSHostingView(rootView: PaneStack(store: store, addWorkspace: addWorkspace, toolbar: toolbar))
        view.sizingOptions = []
        view.safeAreaRegions = []
        return view
    }

    func updateNSView(_ view: NSHostingView<PaneStack>, context: Context) {
        view.rootView = PaneStack(store: store, addWorkspace: addWorkspace, toolbar: toolbar)
    }
}

private struct PaneStack: View {
    let store: Store
    let addWorkspace: AddWorkspaceAction
    // toolbar is the height of the window's toolbar. The chat scrolls under it,
    // and panes begin below it.
    let toolbar: CGFloat
    @State private var drag: TabDrag?
    // tabs are the frames of the tabs in the panes' space.
    @State private var tabs: [String: CGRect] = [:]

    var body: some View {
        GeometryReader { proxy in
            let panes = store.panes
            let whole = CGRect(origin: .zero, size: proxy.size)
            let layout = panes.layout(in: whole.divided(atDistance: toolbar, from: .minYEdge).remainder, bar: barHeight)
            ZStack(alignment: .topLeading) {
                ChatHostingView(store: store, addWorkspace: addWorkspace)
                    .placed(in: whole.divided(atDistance: layout.chatWidth, from: .minXEdge).slice)
                ForEach(panes.files.sorted(), id: \.self) { path in
                    let shown = panes.shows(path)
                    FileView(
                        store: store, path: path, shown: shown, asSource: panes.asSource.contains(path),
                        visit: panes.visits[path], find: panes.find.flatMap { $0.path == path ? $0 : nil })
                        .opacity(shown ? 1 : 0)
                        .allowsHitTesting(shown)
                        .accessibilityHidden(!shown)
                        .placed(in: layout.contents(of: path, in: panes))
                }
                // A file open in two sessions has its own place in each.
                .id(store.selectedSession)
                ForEach(panes.panes) { pane in
                    TabBar(store: store, pane: pane, active: pane.id == panes.active, drag: { tab, point in
                        drag = point.map { TabDrag(tab: tab, point: $0) }
                    }, drop: { tab, point in
                        drag = nil
                        if let target = panes.target(of: tab, at: point, in: layout, tabs: tabs) {
                            store.arrange { $0.drop(tab, on: target) }
                        }
                    })
                    .placed(in: layout.bars[pane.id]!)
                }
                ForEach(layout.dividers) { divider in
                    DividerHandle(divider: divider) { point in store.arrange { $0.move(divider, to: point) } }
                }
                if let drag {
                    if let target = panes.target(of: drag.tab, at: drag.point, in: layout, tabs: tabs) {
                        Rectangle()
                            .fill(.tint.opacity(0.2))
                            .placed(in: layout.area(of: target))
                            .allowsHitTesting(false)
                            .accessibilityIdentifier("tab-target")
                    }
                    TabLabel(tab: drag.tab, ephemeral: false)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(.regularMaterial, in: .rect(cornerRadius: 6))
                        .shadow(radius: 4)
                        .offset(x: drag.point.x + 8, y: drag.point.y + 8)
                        .allowsHitTesting(false)
                }
            }
            .background {
                PressMonitor { point in
                    let pane = layout.pane(at: point)
                    if pane != nil || point.x < layout.chatWidth { store.arrange { $0.use(pane) } }
                }
            }
            .coordinateSpace(.named(panesSpace))
            .onPreferenceChange(TabFrames.self) { tabs = $0 }
            // A tab that closes under the pointer never ends its drag.
            .onChange(of: panes.files) { drag = nil }
        }
    }
}

private let barHeight: CGFloat = 32
private let panesSpace = "panes"

private struct TabDrag {
    let tab: String
    let point: CGPoint
}

private struct TabFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]

    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { $1 }
    }
}

private extension View {
    // placed puts a view at a frame of the panes' space.
    func placed(in frame: CGRect) -> some View {
        self.frame(width: frame.width, height: frame.height).position(x: frame.midX, y: frame.midY)
    }
}

// TabBar is a pane's tabs in a row, which scrolls once they overflow, and what
// has the lines of files wrap and switches the Markdown file shown between its
// preview and its source.
private struct TabBar: View {
    let store: Store
    let pane: Pane
    // active is whether files open in this pane.
    let active: Bool
    // drag tells where a tab is dragged, and nil once that ends.
    let drag: (String, CGPoint?) -> Void
    let drop: (String, CGPoint) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ScrollViewReader { scroller in
                ScrollView(.horizontal) {
                    HStack(spacing: 0) {
                        ForEach(pane.tabs, id: \.self) { tab in
                            TabButton(
                                store: store, tab: tab, shown: tab == pane.shown,
                                ephemeral: tab == pane.ephemeral, active: active, drag: drag, drop: drop)
                        }
                    }
                }
                .scrollIndicators(.never)
                .onChange(of: pane.shown, initial: true) { scroller.scrollTo(pane.shown) }
            }
            let asSource = store.panes.asSource.contains(pane.shown)
            HStack(spacing: 8) {
                if showsSource(pane.shown, asSource: asSource) { WrapToggle() }
                if isMarkdown(pane.shown) {
                    PreviewToggle(asSource: asSource) { store.arrange { $0.toggleSource(pane.shown) } }
                }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .padding(.horizontal, 8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Tabs")
    }
}

private struct TabButton: View {
    let store: Store
    let tab: String
    let shown: Bool
    let ephemeral: Bool
    let active: Bool
    let drag: (String, CGPoint?) -> Void
    let drop: (String, CGPoint) -> Void
    @State private var hovering = false
    // point is where the tab is dragged. It resets if the drag is cancelled.
    @GestureState private var point: CGPoint?

    var body: some View {
        HStack(spacing: 4) {
            TabLabel(tab: tab, ephemeral: ephemeral)
                .foregroundStyle(shown && active ? .primary : .secondary)
            Button {
                store.arrange { $0.close(tab) }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .opacity(shown || hovering ? 1 : 0)
            .help("Close \(name(tab))")
            .accessibilityLabel("Close \(name(tab))")
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(maxHeight: .infinity)
        .background(.quaternary.opacity(shown ? 1 : 0))
        .overlay(alignment: .trailing) { Divider() }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture { store.arrange { $0.show(tab) } }
        .simultaneousGesture(TapGesture(count: 2).onEnded { store.arrange { $0.keep(tab) } })
        .gesture(
            DragGesture(minimumDistance: 4, coordinateSpace: .named(panesSpace))
                .updating($point) { value, point, _ in point = value.location }
                .onEnded { drop(tab, $0.location) })
        .onChange(of: point) { drag(tab, point) }
        .background {
            GeometryReader { proxy in
                Color.clear.preference(key: TabFrames.self, value: [tab: proxy.frame(in: .named(panesSpace))])
            }
        }
        .help(tooltip)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name(tab))
        .accessibilityAddTraits(shown ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { store.arrange { $0.show(tab) } }
        .accessibilityIdentifier("tab-\(name(tab))")
    }

    // tooltip is the file's path from where the session works.
    private var tooltip: String {
        guard let session = store.selectedSession, let directory = store.listing?.sessions[session]?.directory
        else { return name(tab) }
        return shortPath(tab, in: directory)
    }
}

// TabLabel is a tab's icon and name, in italics for one that the next file
// replaces.
private struct TabLabel: View {
    let tab: String
    let ephemeral: Bool

    var body: some View {
        Label(name(tab), systemImage: "doc")
            .labelStyle(.titleAndIcon)
            .italic(ephemeral)
            .lineLimit(1)
            .fixedSize()
            .font(.callout)
    }
}

private func name(_ path: String) -> String { URL(filePath: path).lastPathComponent }

// DividerHandle is a line between panes, with room around it to drag it by.
private struct DividerHandle: View {
    let divider: PaneLayout.Divider
    let move: (CGPoint) -> Void

    var body: some View {
        Rectangle()
            .fill(.separator)
            .overlay {
                Color.clear
                    .frame(width: divider.vertical ? nil : 9, height: divider.vertical ? 9 : nil)
                    .contentShape(Rectangle())
                    .pointerStyle(divider.vertical ? .rowResize : .columnResize)
                    .gesture(
                        DragGesture(minimumDistance: 1, coordinateSpace: .named(panesSpace))
                            .onChanged { move($0.location) })
            }
            .placed(in: divider.frame)
            .accessibilityElement()
            .accessibilityIdentifier("pane-divider")
    }
}

// PressMonitor tells where in it the user presses, and where the middle of the
// view is that takes the keyboard's focus. The press goes on to what it is on.
private struct PressMonitor: NSViewRepresentable {
    let press: (CGPoint) -> Void

    func makeNSView(context: Context) -> MonitorView { MonitorView() }

    func updateNSView(_ view: MonitorView, context: Context) { view.press = press }

    static func dismantleNSView(_ view: MonitorView, coordinator: ()) { view.stop() }

    final class MonitorView: NSView {
        var press: (CGPoint) -> Void = { _ in }
        private var clicks: Any?
        private var focus: NSKeyValueObservation?

        override var isFlipped: Bool { true }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        func stop() {
            if let clicks { NSEvent.removeMonitor(clicks) }
            (clicks, focus) = (nil, nil)
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stop()
            guard let window else { return }
            clicks = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
                MainActor.assumeIsolated {
                    if let self, event.window === self.window { self.tell(self.convert(event.locationInWindow, from: nil)) }
                }
                return event
            }
            focus = window.observe(\.firstResponder, options: .new) { [weak self] _, change in
                MainActor.assumeIsolated {
                    guard let self, let view = change.newValue as? NSView else { return }
                    self.tell(self.convert(CGPoint(x: view.visibleRect.midX, y: view.visibleRect.midY), from: view))
                }
            }
        }

        private func tell(_ point: CGPoint) {
            if bounds.contains(point) { press(point) }
        }
    }
}
#endif
