import OxKit
import SwiftUI

// SidebarView lists every workspace's sessions, each workspace a section
// named by its directory, with children nested beneath their parents. Each
// workspace header and session has a menu of actions, and the bottom bar adds
// a workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void

    var body: some View {
        List(selection: Binding(get: { store.selection }, set: { store.select($0) })) {
            ForEach(store.shownWorkspaces) { workspace in
                Section {
                    SessionRows(nodes: store.tree(workspace.id), store: store)
                } header: {
                    Text((workspace.path as NSString).lastPathComponent)
                        .contextMenu { WorkspaceMenu(store: store, workspace: workspace.id) }
                }
            }
        }
        .listStyle(.sidebar)
        .contextMenu(forSelectionType: String.self) { ids in
            if ids.count == 1, let id = ids.first {
                SessionActions(store: store, session: id, inContextMenu: true)
            }
        }
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 8) {
                Button(action: addWorkspace) {
                    Image(systemName: "plus")
                }
                .buttonStyle(.borderless)
                .help("Add Workspace")
                .accessibilityLabel("Add Workspace")
                .disabled(!store.canAddWorkspace)
                if store.listing != nil, case .down = store.link {
                    Label("Reconnecting to oxd…", systemImage: "bolt.horizontal.circle")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(10)
        }
    }
}

// WorkspaceMenu is a workspace header's menu.
private struct WorkspaceMenu: View {
    let store: Store
    let workspace: String

    var body: some View {
        Button("New Session…") { store.openNewSession(workspace: workspace) }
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
            Button("Unpin") { if let session { store.unpin(session) } }
                .disabled(session.map { !store.canPin($0) } ?? true)
        } else {
            Button("Pin") { if let session { store.pin(session) } }
                .disabled(session.map { !store.canPin($0) } ?? true)
        }
        if current?.archived == true {
            Button("Unarchive") { if let session { store.unarchive(session) } }
                .disabled(session.map { !store.canUnarchive($0) } ?? true)
        } else {
            Button("Archive") { if let session { store.archive(session) } }
                .keyboardShortcut("a", modifiers: [.command, .control])
                .disabled(session.map { !store.canArchive($0) } ?? true)
        }
        Divider()
        Button("Delete…") { if let session { store.askToDestroy(session) } }
            .disabled(session.map { !store.canDestroy($0) } ?? true)
    }
}

// SessionRows lists sessions with their children beneath them, to any depth.
// A session with children is expanded unless the user collapsed it.
struct SessionRows: View {
    let nodes: [SessionNode]
    let store: Store

    var body: some View {
        ForEach(nodes) { node in
            if let children = node.children {
                DisclosureGroup(isExpanded: expanded(node.id)) {
                    SessionRows(nodes: children, store: store)
                } label: {
                    SessionRow(session: node.session).equatable()
                }
                .tag(node.id)
            } else {
                SessionRow(session: node.session).equatable()
                    .tag(node.id)
            }
        }
    }

    private func expanded(_ id: String) -> Binding<Bool> {
        Binding(
            get: { !store.collapsed.contains(id) },
            set: { if $0 == store.collapsed.contains(id) { store.toggleCollapsed(id) } }
        )
    }
}

struct SessionRow: View, Equatable {
    let session: Session

    var body: some View {
        HStack {
            Label {
                Text(session.label).lineLimit(1)
            } icon: {
                if session.archived {
                    Image(systemName: "circle").foregroundStyle(.tertiary)
                } else {
                    switch session.state {
                    case .running:
                        Image(systemName: "circle.circle.fill").foregroundStyle(Color.accentColor)
                            .symbolEffect(.pulse)
                    case .requiresAction:
                        Image(systemName: "circle.fill").foregroundStyle(.orange)
                    case .background:
                        Image(systemName: "circle.circle").foregroundStyle(.secondary)
                    case .idle:
                        Image(systemName: "circle.fill").foregroundStyle(.secondary)
                    case .parked:
                        Image(systemName: "circle").foregroundStyle(.secondary)
                    }
                }
            }
            .foregroundStyle(session.archived ? .secondary : .primary)
            if session.pinned {
                Spacer()
                Image(systemName: "pin.fill").foregroundStyle(.secondary)
            }
        }
    }
}
