import UrKit
import SwiftUI

// SidebarView lists top-level sessions in one of three sections, which a
// segmented control in the toolbar switches between: only the active ones,
// every workspace's by name, and the archived ones by workspace.
// Active and Workspaces list each workspace's drafts above its sessions. Each
// workspace, draft, and session has a menu of actions, and the bottom bar adds
// a workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String?) -> Void

    var body: some View {
        let groups = shownGroups(store.sessionGroups, in: store.section)
        let selected = store.selectedRow
        List(selection: Binding(get: { store.selectedRow }, set: { store.select(row: $0) })) {
            ForEach(groups, id: \.id) { group in
                groupHeading(group)
                groupRows(group, selected: selected)
            }
        }
        .listStyle(.sidebar)
        .toolbar {
#if os(macOS)
            ToolbarItem { sectionPicker }
#else
            ToolbarItem(placement: .principal) { sectionPicker }
#endif
        }
        .overlay {
            if let empty = emptySection {
                Text(empty).foregroundStyle(.secondary)
            }
        }
        // The list starts 8 points below the toolbar. A Mac list takes its top
        // inset from the safe area and ignores content margins.
#if os(macOS)
        .safeAreaPadding(.top, 8)
#else
        .contentMargins(.top, 8, for: .scrollContent)
        // The rows bring their own insets.
        .contentMargins(.horizontal, 0, for: .scrollContent)
#endif
        .environment(\.defaultMinListRowHeight, rowHeight)
        // The sidebar is one color from the window's top edge down, under the
        // toolbar too.
        .scrollContentBackground(.hidden)
        .background(AdaptiveColor.sidebar, ignoresSafeAreaEdges: .all)
#if os(macOS)
        .contextMenu(forSelectionType: SidebarRow.self) { rows in
            if rows.count == 1, let item = rows.first?.item {
                switch item {
                case .session(let id):
                    if store.listing?.sessions[id] != nil { SessionActions(store: store, session: id) }
                case .newSession(let id):
                    DraftActions(store: store, draft: id)
                }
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

    // emptySection says why the shown section lists nothing.
    private var emptySection: String? {
        guard store.listing != nil else { return nil }
        guard shownGroups(store.sessionGroups, in: store.section).isEmpty else { return nil }
        return switch store.section {
        case .workspaces: "No Workspaces"
        case .active: "No Active Sessions"
        case .archived: "No Archived Sessions"
        }
    }

    // sectionPicker switches the section the list shows.
    private var sectionPicker: some View {
        Picker("Section", selection: Binding(get: { store.section }, set: { store.section = $0 })) {
            ForEach(SidebarSection.allCases, id: \.self) { section in
                Label(section.title, systemImage: section.systemImage)
                    .labelStyle(.iconOnly)
                    .help(section.title)
                    .tag(section)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
    }

    private func toggle(_ key: SidebarGroup) {
        withAnimation(.disclosure(opening: store.collapsed.contains(key))) {
            store.toggleCollapsed(key)
        }
    }

    // groupRows lists a workspace's drafts and sessions beneath its heading,
    // which the user opens and closes under Workspaces and Active together and
    // under Archived apart from them.
    @ViewBuilder private func groupRows(_ group: ShownGroup, selected: SidebarRow?) -> some View {
        if !store.collapsed.contains(group.group) {
            ForEach(group.drafts, id: \.self) { draft in
                if let label = store.draftLabels[draft] {
                    let row = SidebarRow(group: group.group, item: .newSession(draft))
                    SidebarDraftRow(store: store, row: row, label: label, selected: row == selected)
                }
            }
            sessionRows(group.sessions, in: group.group, selected: selected)
        }
    }

    // A workspace heading toggles its rows, starts a session, and offers the
    // workspace menu.
    private func groupHeading(_ group: ShownGroup) -> some View {
        let archived = group.group == .archivedWorkspace(group.workspace.id)
        let open = !store.collapsed.contains(group.group)
        return GroupHeading(
            name: group.workspace.displayName,
            open: group.drafts.isEmpty && group.sessions.isEmpty ? nil : open,
            identifier: archived ? "archived-workspace-\(group.workspace.id)" : "workspace-\(group.workspace.id)",
            canNewSession: store.canNewSession,
            toggle: { toggle(group.group) },
            newSession: archived ? nil : { openNewSession(group.workspace.id) }
        )
        .contextMenu {
            WorkspaceMenu(store: store, workspace: group.workspace.id, openNewSession: openNewSession)
        }
    }

    // sessionRows lists each session with the children sidebarEntries shows
    // beneath it, a step further in for each level. A session with children
    // has a chevron that opens and closes its family.
    private func sessionRows(
        _ nodes: [SessionNode], in group: SidebarGroup, selected: SidebarRow?
    ) -> some View {
        ForEach(sidebarEntries(nodes, in: group, open: store.openFamilies)) { entry in
            let family = entry.hasChildren ? store.openFamilies.contains(entry.row) : nil
            SidebarSessionRow(
                store: store, row: entry.row, session: entry.session, depth: entry.depth, family: family,
                selected: entry.row == selected, toggle: { toggleFamily(entry.row) })
        }
    }

    private func toggleFamily(_ row: SidebarRow) {
        withAnimation(.disclosure(opening: !store.openFamilies.contains(row))) {
            store.toggleFamily(row)
        }
    }
}

struct ReconnectingLabel: View {
    let store: Store

    var body: some View {
        if store.listing != nil, !store.link.isUp {
            Label("Reconnecting to urd…", systemImage: "bolt.horizontal.circle")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }
}

// NoListing stands in for the listing urd has not sent: why the link is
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

extension SidebarSection {
    var systemImage: String {
        switch self {
        case .workspaces: "folder"
        case .active: "bolt"
        case .archived: "archivebox"
        }
    }
}

extension UrKit.Link {
    var isUp: Bool {
        if case .up = self { true } else { false }
    }
}

private struct WorkspaceMenu: View {
    let store: Store
    let workspace: String
    let openNewSession: (String?) -> Void

    var body: some View {
        Button("New Session…") { openNewSession(workspace) }
            .disabled(!store.canNewSession)
        Button("Rename…") { store.askToRenameWorkspace(workspace) }
        Divider()
        Button("Remove Workspace…") { store.askToRemoveWorkspace(workspace) }
            .disabled(!store.canRemoveWorkspace(workspace))
    }
}

// SessionActions are a session's actions, in its context menu and in the
// Session menu.
struct SessionActions: View {
    let store: Store
    let session: String?

    var body: some View {
        if session.flatMap({ store.listing?.sessions[$0] })?.archived == true {
            ActionButton("Unarchive", on: session, can: store.canUnarchive, act: store.unarchive)
        } else {
            ActionButton("Archive", on: session, can: store.canArchive, act: store.archive)
                .keyboardShortcut("a", modifiers: [.command, .control])
        }
    }
}

// DraftActions are a new-session draft's actions, in its context menu and in
// the Session menu.
struct DraftActions: View {
    let store: Store
    let draft: String

    var body: some View {
        ActionButton("Discard Draft", on: draft, can: store.canDiscard, act: store.discard)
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

// GroupHeading is a workspace's heading. Its name toggles the group, which an
// empty one has no need of, and the button at its end starts a session there.
private struct GroupHeading: View {
    let name: String
    let open: Bool?
    let identifier: String
    let canNewSession: Bool
    let toggle: () -> Void
    // newSession is nil in the archive, which lists no new sessions.
    let newSession: (() -> Void)?

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 6) {
                Text(name).lineLimit(1)
                if let open { Chevron(open: open) }
            }
            .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if open != nil { toggle() } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(open == nil ? .isHeader : [.isHeader, .isButton])
            .accessibilityValue(open.map { $0 ? "Expanded" : "Collapsed" } ?? "")
            .accessibilityAction(.default) { if open != nil { toggle() } }
            .accessibilityIdentifier(identifier)
            if let newSession {
                Button(action: newSession) {
                    Image(systemName: "square.and.pencil")
                        .frame(width: rowHeight, height: rowHeight, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("New Session")
                .accessibilityLabel("New Session in \(name)")
                .disabled(!canNewSession)
            }
        }
        .font(headingFont.weight(.semibold))
        .foregroundStyle(AdaptiveColor.secondary)
        .selectionDisabled()
        .sidebarRow(selected: false)
    }
}

extension Animation {
    // Match UIKit's list updates when opening. Close faster so the hidden
    // rows are gone before the rows below arrive.
    static func disclosure(opening: Bool) -> Animation {
        .easeInOut(duration: opening ? 0.3 : 0.225)
    }
}

// Chevron points down when expanded and right when collapsed.
struct Chevron: View {
    let open: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .font(chevronFont)
            // Rotate in place, even when expanding a process changes the row height.
            .animation(.disclosure(opening: open)) { icon in
                icon.rotationEffect(.degrees(open ? 90 : 0))
            }
            .frame(width: 16)
    }

#if os(macOS)
    private let chevronFont = Font.caption.weight(.semibold)
#else
    private let chevronFont = Font.footnote.weight(.semibold)
#endif
}

extension View {
    // sidebarRow lays out a sidebar row, with a background only while selected
    // and no separator.
    func sidebarRow(selected: Bool) -> some View {
        let row = listRowInsets(EdgeInsets(top: 0, leading: rowInset, bottom: 0, trailing: rowInset))
            .listRowBackground(
                RoundedRectangle(cornerRadius: 6)
                    .fill(AdaptiveColor.selectedRow)
                    .opacity(selected ? 1 : 0)
                    .padding(.horizontal, 8))
#if os(macOS)
        return row.background(RefusesFirstResponder())
#else
        return row.listRowSeparator(.hidden)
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
    // family is whether the session's children show, or nil when its row has
    // no chevron.
    let family: Bool?
    let selected: Bool
    let toggle: () -> Void

    var body: some View {
#if os(macOS)
        label
            .tag(row)
            .sidebarRow(selected: selected)
#else
        NavigationLink(value: row) { label }
            .navigationLinkIndicatorVisibility(.hidden)
            .contextMenu { SessionActions(store: store, session: session.id) }
            .tag(row)
            .sidebarRow(selected: selected)
#endif
    }

    private var label: some View {
        SessionRow(
            session: session, unread: store.isUnread(session.id), indent: CGFloat(depth) * childIndent,
            family: family, toggle: toggle
        ).equatable()
    }
}

// The sizes and colors of the web app's sidebar. On iPhone, text and icons
// follow the user's text size.
#if os(macOS)
private let rowHeight: CGFloat = 32
// A Mac list insets its rows 16 points itself.
private let rowInset: CGFloat = 0
private let leadWidth: CGFloat = 18
private let rowFont = Font.body
private let headingFont = Font.callout
private let iconFont = Font.body
#else
private let rowHeight: CGFloat = 44
private let rowInset: CGFloat = 16
private let leadWidth: CGFloat = 22
private let rowFont = Font.callout
private let headingFont = Font.subheadline
private let iconFont = Font.subheadline
#endif

// childIndent steps each child session in from its parent.
private let childIndent: CGFloat = 16

// AdaptiveColor is one color in light mode and another in dark.
private struct AdaptiveColor: ShapeStyle {
    let light: Color
    let dark: Color

    func resolve(in environment: EnvironmentValues) -> Color {
        environment.colorScheme == .dark ? dark : light
    }

    static let sidebar = AdaptiveColor(light: Color(white: 250 / 255), dark: Color(white: 23 / 255))
    static let selectedRow = AdaptiveColor(light: Color(white: 245 / 255), dark: Color(white: 38 / 255))
    static let secondary = AdaptiveColor(light: Color(white: 115 / 255), dark: Color(white: 161 / 255))
    static let idle = AdaptiveColor(
        light: Color(red: 174 / 255, green: 174 / 255, blue: 178 / 255),
        dark: Color(red: 99 / 255, green: 99 / 255, blue: 102 / 255))
}

// Drafts share the session rows' lead and title columns.
private struct SidebarDraftRow: View {
    let store: Store
    let row: SidebarRow
    let label: String
    let selected: Bool

    var body: some View {
#if os(macOS)
        content
            .tag(row)
            .sidebarRow(selected: selected)
#else
        NavigationLink(value: row) { content }
            .navigationLinkIndicatorVisibility(.hidden)
            .contextMenu { DraftActions(store: store, draft: row.item.id) }
            .tag(row)
            .sidebarRow(selected: selected)
#endif
    }

    private var content: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc")
                .font(iconFont)
                .foregroundStyle(AdaptiveColor.secondary)
                .frame(width: leadWidth)
            FadingText(text: label)
        }
        .font(rowFont)
        .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue("Draft")
        .accessibilityIdentifier("draft")
    }
}

// StatusDot is a session row's lead: a dot colored for what its agent does,
// hollow while no agent holds the session open, or an alert for a call that
// waits for approval.
private struct StatusDot: View {
    let session: Session

    var body: some View {
        if session.asking {
            Image(systemName: "exclamationmark.circle").font(iconFont).foregroundStyle(Color.accentColor)
        } else {
            switch session.state {
            case .starting, .stopping: hollow.foregroundStyle(.green)
            case .working, .interrupting: filled.foregroundStyle(.green)
            case .ready: filled.foregroundStyle(AdaptiveColor.idle)
            case .stopped: hollow.foregroundStyle(AdaptiveColor.idle)
            }
        }
    }

    private var filled: some View { Circle().frame(width: size, height: size) }
    private var hollow: some View { Circle().strokeBorder(lineWidth: 1.5).frame(width: size, height: size) }

    private let size: CGFloat = 9
}

// SessionRow is a session's row, with the chevron that shows or hides its
// children when it has one.
struct SessionRow: View, Equatable {
    let session: Session
    // unread is whether the row marks the session's latest turn unread.
    let unread: Bool
    // indent steps the row's content in from its leading edge.
    var indent: CGFloat = 0
    var family: Bool? = nil
    var toggle: () -> Void = {}

    nonisolated static func == (a: SessionRow, b: SessionRow) -> Bool {
        a.session == b.session && a.unread == b.unread && a.indent == b.indent && a.family == b.family
    }

    var body: some View {
        ProcessCount(starts: session.processStarts) { processes in
            row(processes: processes)
        }
    }

    private func row(processes: Int) -> some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                StatusDot(session: session)
                    .frame(width: leadWidth)
                    .accessibilityHidden(true)
                label(processes: processes)
                if let family {
                    // A plain button takes its own click or tap, so the row
                    // neither selects nor opens the session.
                    Button(action: toggle) {
                        Chevron(open: family).foregroundStyle(AdaptiveColor.secondary).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(family ? "Hide Child Sessions" : "Show Child Sessions")
                }
            }
            .padding(.leading, indent)
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 4) {
                if processes > 0 {
                    Image(systemName: "apple.terminal").font(iconFont).foregroundStyle(.green)
                }
                if unread {
                    Circle().fill(Color.accentColor).frame(width: 8, height: 8)
                }
            }
            .accessibilityHidden(true)
        }
        .font(rowFont)
        .frame(minHeight: rowHeight)
    }

    private func label(processes: Int) -> some View {
        FadingText(text: session.label)
            .fontWeight(unread ? .semibold : nil)
            // VoiceOver reads the label, then the status the icons show.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(session.label)
            .accessibilityValue(
                status + (processes > 0 ? ", Has active shell commands" : "") + (unread ? ", Unread" : ""))
            .accessibilityIdentifier("session-\(session.id)")
    }

    private var status: String {
        if session.asking { return "Waiting for approval" }
        return switch session.state {
        case .starting: "Opening"
        case .ready: "Open"
        case .working, .interrupting: "Running"
        case .stopping: "Parking"
        case .stopped: "Parked"
        }
    }
}

// FadingText sets text on one line, and fades its end out when the width it
// is offered cuts it short.
struct FadingText: View {
    let text: String

    var body: some View {
        ViewThatFits(in: .horizontal) {
            Text(text).lineLimit(1).fixedSize()
            Text(text).lineLimit(1).fixedSize()
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .clipped()
                .mask {
                    HStack(spacing: 0) {
                        Rectangle()
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: fadeWidth)
                    }
                }
        }
    }

    private let fadeWidth: CGFloat = 24
}

#if os(macOS)
// RefusesFirstResponder keeps the table it sits in from taking keyboard focus
// when clicked. The sidebar is used with the pointer, and a table without
// focus draws its selection gray rather than in the accent color.
private struct RefusesFirstResponder: NSViewRepresentable {
    // Hidden, the view stays out of hit testing, which would otherwise find
    // it in place of the row's title.
    func makeNSView(context: Context) -> NSView {
        let view = Finder()
        view.isHidden = true
        return view
    }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Finder: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            var view = superview
            while let current = view, !(current is NSTableView) { view = current.superview }
            (view as? NSTableView)?.refusesFirstResponder = true
        }
    }
}
#endif
