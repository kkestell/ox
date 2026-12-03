import OxKit
import SwiftUI

// SidebarView lists the workspaces that show sessions, each a section named
// by its directory, with children nested beneath their parents, and then the
// empty workspaces in one collapsed section. Each workspace and session has a
// menu of actions, and the bottom bar adds a workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String?) -> Void
    @State private var showEmpty = false

    var body: some View {
        let sidebar = store.sidebar
        List(selection: Binding(get: { store.selection }, set: { store.select($0) })) {
            ForEach(sidebar.sections) { section in
                Section {
                    SessionRows(nodes: section.sessions, store: store)
                } header: {
                    heading(section.workspace)
                }
            }
            if !sidebar.empty.isEmpty {
                Section {
                } header: {
                    emptyHeading(count: sidebar.empty.count)
                }
                if showEmpty {
                    ForEach(sidebar.empty) { workspace in
                        Section {
                        } header: {
                            heading(workspace)
#if os(macOS)
                                .contextMenu {
                                    WorkspaceMenu(store: store, workspace: workspace.id, openNewSession: openNewSession)
                                }
#endif
                        }
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 8, for: .scrollContent)
#if os(macOS)
        // The list draws no background of its own, so the sidebar is one
        // color from the window's top edge down, under the toolbar too.
        .scrollContentBackground(.hidden)
        // Each workspace's section carries its ID as its tag, so a right
        // click on its header gives the menu the workspace's ID.
        .contextMenu(forSelectionType: String.self) { ids in
            if ids.count == 1, let id = ids.first {
                if store.listing?.sessions[id] != nil {
                    SessionActions(store: store, session: id, inContextMenu: true)
                } else if store.listing?.workspaces.contains(where: { $0.id == id }) == true {
                    WorkspaceMenu(store: store, workspace: id, openNewSession: openNewSession)
                }
            }
        }
#else
        .overlay {
            if store.listing == nil {
                if case .down(let error?) = store.link {
                    ContentUnavailableView(
                        "Can’t Connect to Mac", systemImage: "bolt.horizontal.circle", description: Text(error))
                } else {
                    ProgressView()
                }
            }
        }
#endif
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 8) {
                Button(action: addWorkspace) {
                    Image(systemName: "plus")
#if os(iOS)
                        .frame(minWidth: 44, minHeight: 44)
#endif
                }
                .buttonStyle(.borderless)
                .help("Add Workspace")
                .accessibilityLabel("Add Workspace")
                .disabled(!store.canAddWorkspace)
                ReconnectingLabel(store: store)
                Spacer()
            }
            .padding(10)
        }
    }

    // emptyHeading names the empty workspaces' section, with a chevron after
    // the name, as a session with children has, that shows or hides them.
    private func emptyHeading(count: Int) -> some View {
        Button {
            showEmpty.toggle()
        } label: {
            HStack {
                Text(count == 1 ? "1 More Workspace" : "\(count) More Workspaces")
                Image(systemName: "chevron.right")
                    .rotationEffect(.degrees(showEmpty ? 90 : 0))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 16, height: 16)
                Spacer()
            }
            .frame(minHeight: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(showEmpty ? "Hide Empty Workspaces" : "Show Empty Workspaces")
    }

    @ViewBuilder private func heading(_ workspace: Workspace) -> some View {
        let name = workspace.name
#if os(macOS)
        WorkspaceHeader(
            name: name, canNewSession: store.canNewSession,
            newSession: { openNewSession(workspace.id) })
#else
        HStack {
            Text(name)
            Spacer()
            Menu {
                WorkspaceMenu(store: store, workspace: workspace.id, openNewSession: openNewSession)
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("Actions for \(name)")
        }
#endif
    }
}

struct ReconnectingLabel: View {
    let store: Store

    var body: some View {
        if store.listing != nil, isReconnecting {
            Label("Reconnecting to oxd…", systemImage: "bolt.horizontal.circle")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private var isReconnecting: Bool {
        if case .up = store.link { return false }
        return true
    }
}

#if os(macOS)
// WorkspaceHeader is a workspace's section header on the Mac: its name, and a
// New Session button that shows while the pointer is over the header.
private struct WorkspaceHeader: View {
    let name: String
    let canNewSession: Bool
    let newSession: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack {
            Text(name)
            Spacer()
            Button(action: newSession) {
                Image(systemName: "plus")
                    .font(.system(size: 14, weight: .medium))
                    .frame(width: 22, height: 22)
            }
            .buttonStyle(.borderless)
            .padding(.trailing, 12)
            .help("New Session…")
            .accessibilityLabel("New Session in \(name)")
            .disabled(!canNewSession)
            .opacity(hovering ? 1 : 0)
        }
        .frame(minHeight: 28)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}
#endif

// WorkspaceMenu is a workspace's menu.
private struct WorkspaceMenu: View {
    let store: Store
    let workspace: String
    let openNewSession: (String?) -> Void

    var body: some View {
        Button("New Session…") { openNewSession(workspace) }
            .disabled(!store.canNewSession)
        Toggle(
            "Show Archived Sessions",
            isOn: Binding(
                get: { store.showArchived.contains(workspace) },
                set: { _ in store.toggleShowArchived(workspace) }))
        Divider()
        Button("Remove Workspace…") { store.askToRemoveWorkspace(workspace) }
            .disabled(!store.canRemoveWorkspace(workspace))
    }
}

// SessionActions are a session's actions, in its context menu and in the
// Session menu: Pin or Unpin, Archive or Unarchive, and Delete. A context menu
// lists only what applies to its session, so a child's leaves out Pin.
struct SessionActions: View {
    let store: Store
    let session: String?
    var inContextMenu = false

    var body: some View {
        let current = session.flatMap { store.listing?.sessions[$0] }
        if inContextMenu, current?.parentID != nil {
            EmptyView()
        } else if current?.pinned == true {
            ActionButton("Unpin", on: session, can: store.canPin, act: store.unpin)
        } else {
            ActionButton("Pin", on: session, can: store.canPin, act: store.pin)
        }
        if current?.archived == true {
            ActionButton("Unarchive", on: session, can: store.canUnarchive, act: store.unarchive)
        } else {
            ActionButton("Archive", on: session, can: store.canArchive, act: store.archive)
                .keyboardShortcut("a", modifiers: [.command, .control])
        }
        Divider()
        ActionButton("Delete…", on: session, can: store.canDestroy, act: store.askToDestroy)
    }
}

// ActionButton runs act on target, and is disabled without a target or when
// can refuses it.
struct ActionButton<Target>: View {
    let title: String
    let target: Target?
    let can: @MainActor (Target) -> Bool
    let act: @MainActor (Target) -> Void

    init(
        _ title: String, on target: Target?, can: @escaping @MainActor (Target) -> Bool,
        act: @escaping @MainActor (Target) -> Void
    ) {
        self.title = title
        self.target = target
        self.can = can
        self.act = act
    }

    var body: some View {
        Button(title) { if let target { act(target) } }
            .disabled(!(target.map(can) ?? false))
    }
}

// SessionRows lists sessions with their children indented beneath them, to
// any depth. A session with children has a chevron after its title that hides
// or shows them, and they show unless the user hid them. The rows stay flat,
// rather than a disclosure outline, so a row has no space for a chevron
// beside its icon to keep once its last child goes.
struct SessionRows: View {
    let nodes: [SessionNode]
    let store: Store
    var depth = 0

    var body: some View {
        ForEach(nodes) { node in
            let expanded = node.children.map { _ in !store.collapsed.contains(node.id) }
            row(node.session, expanded: expanded)
                .tag(node.id)
            if let children = node.children, expanded == true {
                SessionRows(nodes: children, store: store, depth: depth + 1)
            }
        }
    }

    @ViewBuilder private func row(_ session: Session, expanded: Bool?) -> some View {
        let row = SessionRow(session: session, expanded: expanded) { store.toggleCollapsed(session.id) }
            .equatable()
            .padding(.leading, CGFloat(depth) * 16)
#if os(iOS)
        NavigationLink(value: session.id) { row }
            .contextMenu { SessionActions(store: store, session: session.id, inContextMenu: true) }
#else
        row
#endif
    }
}

// SessionRow is a session's row. expanded is nil for a session without
// children, and otherwise whether they show.
struct SessionRow: View, Equatable {
    let session: Session
    let expanded: Bool?
    let toggle: () -> Void

    nonisolated static func == (a: SessionRow, b: SessionRow) -> Bool {
        a.session == b.session && a.expanded == b.expanded
    }

    var body: some View {
        HStack {
            label
            if let expanded {
                Button(action: toggle) {
                    Image(systemName: "chevron.right")
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(expanded ? "Hide Child Sessions" : "Show Child Sessions")
            }
            if session.pinned {
                Spacer()
                Image(systemName: "pin.fill").foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
        }
    }

    private var label: some View {
        Label {
            Text(session.label).lineLimit(1)
        } icon: {
            Group {
                if session.archived {
                    Image(systemName: "archivebox")
                } else {
                    switch session.state {
                    case .running:
                        ProgressView().controlSize(.small)
                    case .requiresAction:
                        Image(systemName: "exclamationmark.bubble.fill").foregroundStyle(.orange)
                    case .background:
                        Image(systemName: "clock")
                    case .idle:
                        Image(systemName: "bubble.left.fill")
                    case .parked:
                        Image(systemName: "bubble.left")
                    }
                }
            }
            .imageScale(.medium)
            .foregroundStyle(.secondary)
        }
        .foregroundStyle(session.archived ? .secondary : .primary)
        // VoiceOver reads the label, then the status the icons show.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(session.label)
        .accessibilityValue(status)
    }

    private var status: String {
        let state =
            if session.archived {
                "Archived"
            } else {
                switch session.state {
                case .running: "Running"
                case .requiresAction: "Waiting on you"
                case .background: "Idle, background work running"
                case .idle: "Idle"
                case .parked: "Parked"
                }
            }
        return session.pinned ? state + ", Pinned" : state
    }
}
