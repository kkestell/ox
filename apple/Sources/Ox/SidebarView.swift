import OxKit
import SwiftUI

// SidebarView lists every workspace by name, each a section named by its
// directory, with children nested beneath their parents. Each workspace and
// session has a menu of actions, and the bottom bar adds a workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String?) -> Void

    var body: some View {
        List(selection: Binding(get: { store.selection }, set: { store.select($0) })) {
            ForEach(store.sidebar) { section in
                Section {
                    SessionRows(nodes: section.sessions, store: store)
#if os(macOS)
                    if !section.older.isEmpty {
                        let open = store.openOlder.contains(section.id)
                        olderRow(section, open: open)
                        if open {
                            SessionRows(nodes: section.older, store: store)
                        }
                    }
#else
                    if !section.older.isEmpty {
                        DisclosureGroup(
                            isExpanded: Binding(
                                get: { store.openOlder.contains(section.id) },
                                set: { if $0 != store.openOlder.contains(section.id) { store.toggleOlder(section.id) } })
                        ) {
                            SessionRows(nodes: section.older, store: store)
                        } label: {
                            olderLabel(section)
                        }
                    }
#endif
                } header: {
                    heading(section.workspace)
                }
            }
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 8, for: .scrollContent)
#if os(macOS)
        // The list draws no background of its own, so the sidebar is one
        // color from the window's top edge down, under the toolbar too.
        .scrollContentBackground(.hidden)
        .contextMenu(forSelectionType: String.self) { ids in
            if ids.count == 1, let id = ids.first, store.listing?.sessions[id] != nil {
                SessionActions(store: store, session: id, inContextMenu: true)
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
                .accessibilityIdentifier("add-workspace")
                .disabled(!store.canAddWorkspace)
                ReconnectingLabel(store: store)
                Spacer()
            }
            .padding(10)
        }
    }

#if os(macOS)
    // olderRow heads a workspace's older sessions, which follow it while it is
    // open. A click anywhere on it opens or closes it, and it never selects.
    private func olderRow(_ section: SidebarSection, open: Bool) -> some View {
        Button { store.toggleOlder(section.id) } label: {
            HStack {
                Text("Older (\(section.older.count))").font(.callout).foregroundStyle(.secondary)
                    // Lines the text up with the sessions' circles.
                    .padding(.leading, 6)
                Spacer(minLength: 0)
                DisclosureChevron.image(open: open)
            }
            .padding(.trailing, trailingInset)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .selectionDisabled()
        .accessibilityIdentifier("older-\(section.id)")
    }
#else
    // olderLabel is the label of a workspace's older group, which never
    // selects. A tap would select the row, so the label is a button that
    // toggles the group.
    private func olderLabel(_ section: SidebarSection) -> some View {
        Button { store.toggleOlder(section.id) } label: {
            Text("Older (\(section.older.count))")
                .foregroundStyle(.secondary)
                // Matches the gap between a session's chevron and its icon.
                .padding(.leading, 5)
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .selectionDisabled()
    }
#endif

    @ViewBuilder private func heading(_ workspace: Workspace) -> some View {
        let name = workspace.name
#if os(macOS)
        WorkspaceHeader(
            name: name, canNewSession: store.canNewSession,
            newSession: { openNewSession(workspace.id) }
        )
        .accessibilityIdentifier("workspace-\(workspace.id)")
        .contextMenu {
            WorkspaceMenu(store: store, workspace: workspace.id, openNewSession: openNewSession)
        }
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
            .padding(.trailing, 17)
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

#if os(macOS)
// SessionRows lists sessions as an outline: each session's children follow it,
// indented a step, unless the user hid them with the chevron at the end of its
// row.
struct SessionRows: View {
    let nodes: [SessionNode]
    let store: Store
    var depth = 0

    // childIndent puts a child's circle under its parent's title.
    private let childIndent: CGFloat = 20

    var body: some View {
        ForEach(nodes) { node in
            let open = !store.collapsed.contains(node.id)
            HStack {
                SessionRow(session: node.session).equatable()
                if node.children != nil {
                    DisclosureChevron(open: open) { store.toggleCollapsed(node.id) }
                        .accessibilityIdentifier("children-\(node.id)")
                }
            }
            .padding(.leading, CGFloat(depth) * childIndent)
            .padding(.trailing, trailingInset)
            .tag(node.id)
            if let children = node.children, open {
                SessionRows(nodes: children, store: store, depth: depth + 1)
            }
        }
    }
}

// DisclosureChevron shows and hides what follows a sidebar row: right while
// hidden, down while shown.
struct DisclosureChevron: View {
    let open: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) { Self.image(open: open).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityLabel(open ? "Collapse" : "Expand")
    }

    static func image(open: Bool) -> some View {
        Image(systemName: open ? "chevron.down" : "chevron.right")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
            .frame(width: trailingColumn, height: 16)
    }
}
#else
// SessionRows lists sessions as an outline, each session with children a
// disclosure group whose children show unless the user hid them.
struct SessionRows: View {
    let nodes: [SessionNode]
    let store: Store

    var body: some View {
        ForEach(nodes) { node in
            if let children = node.children {
                DisclosureGroup(
                    isExpanded: Binding(
                        get: { !store.collapsed.contains(node.id) },
                        set: { if $0 == store.collapsed.contains(node.id) { store.toggleCollapsed(node.id) } })
                ) {
                    SessionRows(nodes: children, store: store)
                } label: {
                    row(node.session)
                }
            } else {
                row(node.session)
            }
        }
    }

    private func row(_ session: Session) -> some View {
        NavigationLink(value: session.id) { SessionRow(session: session).equatable() }
            .contextMenu { SessionActions(store: store, session: session.id, inContextMenu: true) }
            .tag(session.id)
    }
}
#endif

// trailingColumn is the width of the column that holds a row's pin and
// chevron, so their centers line up.
private let trailingColumn: CGFloat = 16

#if os(macOS)
// trailingInset moves a row's trailing column in, so the gap after it matches
// the gap before the row's circle.
private let trailingInset: CGFloat = 6
#endif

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
