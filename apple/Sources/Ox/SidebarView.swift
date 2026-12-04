import OxKit
import SwiftUI

// SidebarView lists top-level sessions in groups the user opens and closes:
// the active ones, every workspace's by name, and the archived ones. Each
// workspace and session has a menu of actions, and the bottom bar adds a
// workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String?) -> Void

    var body: some View {
        List(selection: Binding(get: { store.selectedRow }, set: { store.select(row: $0) })) {
            let groups = store.sessionGroups
            if !groups.active.isEmpty {
                group(.active, "Active") {
                    sessionRows(groups.active, in: .active)
                }
            }
            if store.listing != nil {
                group(.workspaces, "Workspaces") {
                    ForEach(groups.workspaces.map { Keyed(id: .workspace($0.id), value: $0) }) { entry in
                        workspaceGroup(entry.value, key: entry.id)
                    }
                }
            }
            if !groups.archived.isEmpty {
                group(.archived, "Archived") {
                    ForEach(groups.archived.map { Keyed(id: .archivedWorkspace($0.id), value: $0) }) { entry in
                        workspaceGroup(entry.value, key: entry.id)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 8, for: .scrollContent)
        // The list draws no background of its own, so the sidebar is one
        // color from the window's top edge down, under the toolbar too.
        .scrollContentBackground(.hidden)
#if os(macOS)
        .contextMenu(forSelectionType: SidebarRow.self) { rows in
            if rows.count == 1, let id = rows.first?.session, store.listing?.sessions[id] != nil {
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
                .accessibilityIdentifier("add-workspace")
                .disabled(!store.canAddWorkspace)
                ReconnectingLabel(store: store)
                Spacer()
            }
            .padding(10)
        }
#else
        .overlay {
            if store.listing == nil { NoListing(store: store, title: "Can’t Connect to Mac") }
        }
        .toolbar {
            ToolbarItem(placement: .bottomBar) {
                Button(action: addWorkspace) {
                    Label("Add Workspace", systemImage: "folder.badge.plus")
                }
                .disabled(!store.canAddWorkspace)
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .status) {
                ReconnectingLabel(store: store)
            }
        }
#endif
    }

    // group lists a heading the user clicks or taps to show or hide content,
    // and the content while it shows. Groups are rows rather than sections or
    // disclosure groups, so every row starts at the same left edge.
    @ViewBuilder private func group(
        _ key: SidebarGroup, _ title: String, @ViewBuilder content: () -> some View
    ) -> some View {
        let open = !store.collapsed.contains(key)
        GroupHeading(open: open, identifier: "group-\(title.lowercased())", toggle: { toggle(key) }) {
            Text(title).font(groupFont).foregroundStyle(.secondary)
        }
        .padding(.top, 12)
        if open { content() }
    }

    private func toggle(_ key: SidebarGroup) {
        // Opening matches the timing of UIKit's list updates; closing runs
        // faster, so the hidden rows are gone before the rows below arrive.
        let closing = !store.collapsed.contains(key)
        withAnimation(.easeInOut(duration: closing ? 0.225 : 0.3)) {
            store.toggleCollapsed(key)
        }
    }

    // workspaceGroup lists a workspace as a group of its sessions, under
    // Workspaces or under Archived, which the user opens and closes apart from
    // the same workspace in the other group. Under Workspaces, its heading
    // starts a session in it and has its menu.
    @ViewBuilder private func workspaceGroup(_ entry: WorkspaceSessions, key: SidebarGroup) -> some View {
        let archived = key == .archivedWorkspace(entry.id)
        let open = !store.collapsed.contains(key)
        GroupHeading(
            open: open, identifier: archived ? "archived-workspace-\(entry.id)" : "workspace-\(entry.id)",
            toggle: { toggle(key) }
        ) {
            Text(entry.workspace.name).font(.headline).foregroundStyle(.primary)
        } accessory: {
            if !archived {
                Button { openNewSession(entry.id) } label: {
                    Image(systemName: "square.and.pencil")
                }
                .buttonStyle(.borderless)
                .tint(.primary)
                .help("New Session…")
                .accessibilityLabel("New Session in \(entry.workspace.name)")
                .accessibilityIdentifier("new-session-\(entry.id)")
                .disabled(!store.canNewSession)
            }
        }
        .contextMenu {
            if !archived {
                WorkspaceMenu(store: store, workspace: entry.id, openNewSession: openNewSession)
            }
        }
        if open {
            sessionRows(entry.sessions, in: key)
        }
    }

    // sessionRows lists each session with its children beneath it, a step
    // further in for each level.
    private func sessionRows(_ nodes: [SessionNode], in group: SidebarGroup) -> some View {
        let rows = nodes.flatMap { $0.flattened() }.map {
            Keyed(id: SidebarRow(group: group, session: $0.session.id), value: $0)
        }
        return ForEach(rows) { row in
            SidebarSessionRow(store: store, row: row.id, session: row.value.session, depth: row.value.depth)
        }
    }

#if os(macOS)
    private let groupFont = Font.subheadline.weight(.semibold)
#else
    private let groupFont = Font.title3.weight(.semibold)
#endif
}

struct ReconnectingLabel: View {
    let store: Store

    var body: some View {
        if store.listing != nil, !store.link.isUp {
            Label("Reconnecting to oxd…", systemImage: "bolt.horizontal.circle")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }
}

// NoListing stands in for the listing oxd has not sent: why the link is
// down, or a spinner while it connects.
struct NoListing: View {
    let store: Store
    let title: LocalizedStringKey

    var body: some View {
        if case .down(let error?) = store.link {
            ContentUnavailableView(title, systemImage: "bolt.horizontal.circle", description: Text(error))
        } else {
            ProgressView()
        }
    }
}

extension OxKit.Link {
    var isUp: Bool {
        if case .up = self { true } else { false }
    }
}

// WorkspaceMenu is a workspace's menu.
private struct WorkspaceMenu: View {
    let store: Store
    let workspace: String
    let openNewSession: (String?) -> Void

    var body: some View {
        Button("New Session…") { openNewSession(workspace) }
            .disabled(!store.canNewSession)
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

// Keyed is an item and its row ID in the sidebar, which names the group it
// shows in, since a workspace or session can show in more than one group.
private struct Keyed<ID: Hashable, Value>: Identifiable {
    let id: ID
    let value: Value
}

// GroupHeading is a row that heads a group in the sidebar: its label, then a
// chevron, down while the group shows and right while it is hidden, then its
// accessory at the trailing edge. A click or tap anywhere but the accessory
// shows or hides the group, and it never selects.
private struct GroupHeading<Label: View, Accessory: View>: View {
    let open: Bool
    let identifier: String
    let toggle: () -> Void
    @ViewBuilder let label: Label
    @ViewBuilder let accessory: Accessory

    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                label
                Image(systemName: "chevron.right")
                    .font(chevronFont)
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .frame(width: trailingColumn)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .accessibilityAction(.default, toggle)
            .accessibilityIdentifier(identifier)
            Spacer(minLength: 0)
            accessory
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: toggle)
        .selectionDisabled()
        .sidebarRow()
    }

#if os(macOS)
    private let chevronFont = Font.caption.weight(.semibold)
#else
    private let chevronFont = Font.footnote.weight(.semibold)
#endif
}

extension GroupHeading where Accessory == EmptyView {
    init(open: Bool, identifier: String, toggle: @escaping () -> Void, @ViewBuilder label: () -> Label) {
        self.init(open: open, identifier: identifier, toggle: toggle, label: label, accessory: { EmptyView() })
    }
}

extension View {
    // sidebarRow draws a sidebar row with no background or separator, and on
    // iPhone with no indent.
    func sidebarRow() -> some View {
#if os(macOS)
        listRowBackground(Color.clear)
#else
        listRowBackground(Color.clear).listRowSeparator(.hidden).listRowInsets(.leading, 0)
#endif
    }
}

// SidebarSessionRow is a session's row, indented a step for each parent above
// it. On iPhone it leaves out the navigation chevron, as Mail's and Messages'
// lists do, so the only chevrons are the ones that open and close groups.
struct SidebarSessionRow: View {
    let store: Store
    let row: SidebarRow
    let session: Session
    let depth: Int

    var body: some View {
#if os(macOS)
        label
            .tag(row)
            .sidebarRow()
#else
        NavigationLink(value: row) { label }
            .navigationLinkIndicatorVisibility(.hidden)
            .contextMenu { SessionActions(store: store, session: session.id, inContextMenu: true) }
            .tag(row)
            .sidebarRow()
#endif
    }

    private var label: some View {
        SessionRow(session: session).equatable()
            .padding(.leading, CGFloat(depth) * childIndent)
    }

    // childIndent puts a child's circle under its parent's title.
#if os(macOS)
    private let childIndent: CGFloat = 20
#else
    private let childIndent: CGFloat = 30
#endif
}

// trailingColumn is the width of a row's pin and of a heading's chevron.
private let trailingColumn: CGFloat = 16

// StatusDot is the small circle that shows a session's or a tool call's
// state: filled or outlined, in the state's color.
struct StatusDot: View {
    let filled: Bool
    let color: Color

    var body: some View {
        Image(systemName: filled ? "circle.fill" : "circle")
            .font(.system(size: 7, weight: .semibold))
            .foregroundStyle(color)
    }
}

// SessionRow is a session's row.
struct SessionRow: View, Equatable {
    let session: Session

    var body: some View {
        HStack {
            label
            Spacer(minLength: 0)
            if session.pinned {
                Image(systemName: "pin.fill").foregroundStyle(.secondary).frame(width: trailingColumn)
                    .accessibilityHidden(true)
            }
        }
    }

    private var label: some View {
        Label {
            Text(session.label).lineLimit(1)
        } icon: {
            statusDot
        }
        .foregroundStyle(titleStyle)
        // VoiceOver reads the label, then the status the icons show.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(session.label)
        .accessibilityValue(status)
        .accessibilityIdentifier("session-\(session.id)")
    }

    // titleStyle dims a parked session's title, and an archived one's more.
    private var titleStyle: HierarchicalShapeStyle {
        if session.archived { return .tertiary }
        return session.state == .parked ? .secondary : .primary
    }

    // statusDot shows the session's state as a colored circle, outlined for
    // background work, parked, and archived sessions.
    private var statusDot: StatusDot {
        if session.archived { return StatusDot(filled: false, color: .gray.opacity(0.45)) }
        return switch session.state {
        case .running: StatusDot(filled: true, color: .green)
        case .requiresAction: StatusDot(filled: true, color: .orange)
        case .background: StatusDot(filled: false, color: Color(red: 0.1, green: 0.5, blue: 0.2))
        case .idle: StatusDot(filled: true, color: .gray)
        case .parked: StatusDot(filled: false, color: .gray)
        }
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
