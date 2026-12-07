import OxKit
import SwiftUI

// SidebarView lists top-level sessions in one of three sections, which a
// segmented control in the toolbar switches between: only the active and
// pinned ones, every workspace's by name, and the archived ones by workspace.
// Active and Workspaces list each workspace's drafts above its sessions. Each
// workspace, draft, and session has a menu of actions, and the bottom bar adds
// a workspace.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String?) -> Void

#if os(macOS)
    // top is the group at the top of the list, which the bar above it heads.
    @State private var top = SidebarTop()
#endif

    var body: some View {
        let groups = shownGroups(store.sessionGroups, in: store.section)
        List(selection: Binding(get: { store.selectedRow }, set: { store.select(row: $0) })) {
            ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
#if os(macOS)
                // The bar heads the first group, which needs no heading of its
                // own.
                workspaceGroup(group, headed: index > 0)
#else
                workspaceGroup(group, headed: true)
#endif
            }
        }
        .listStyle(.sidebar)
#if os(macOS)
        // The bar heads the group at the top of the list, so the user always
        // sees which workspace the rows there belong to. The list's rows blur
        // and fade beneath it as they do beneath the toolbar.
        .safeAreaBar(edge: .top) {
            if let group = groups.indices.contains(top.group) ? groups[top.group] : groups.first {
                groupHeading(group)
                    .padding(.leading, 15)
                    .padding(.trailing, 12)
                    .padding(.vertical, 4)
            }
        }
        .environment(\.sidebarTop, top)
#endif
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
        .contentMargins(.top, 8, for: .scrollContent)
#if os(iOS)
        // Every row, parent or child, is the 44-point height of a standard
        // iOS list row, and sections sit as close as iOS sets them.
        .environment(\.defaultMinListRowHeight, 44)
        .listSectionSpacing(.compact)
#endif
        // The list draws no background of its own, so the sidebar is one
        // color from the window's top edge down, under the toolbar too.
        .scrollContentBackground(.hidden)
#if os(macOS)
        .contextMenu(forSelectionType: SidebarRow.self) { rows in
            if rows.count == 1, let item = rows.first?.item {
                switch item {
                case .session(let id):
                    if store.listing?.sessions[id] != nil { SessionActions(store: store, session: id, inContextMenu: true) }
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
        // Opening matches the timing of UIKit's list updates; closing runs
        // faster, so the hidden rows are gone before the rows below arrive.
        let closing = !store.collapsed.contains(key)
        withAnimation(.easeInOut(duration: closing ? 0.225 : 0.3)) {
            store.toggleCollapsed(key)
        }
    }

    // workspaceGroup lists a workspace as a group of its drafts and sessions,
    // which the user opens and closes under Workspaces and Active together and
    // under Archived apart from them. Each workspace is its own section, with
    // its heading unless the bar above the list heads it.
    @ViewBuilder private func workspaceGroup(_ group: ShownGroup, headed: Bool) -> some View {
        if headed {
            Section { groupRows(group) } header: { groupHeading(group) }
        } else {
            Section { groupRows(group) }
        }
    }

    @ViewBuilder private func groupRows(_ group: ShownGroup) -> some View {
        if !store.collapsed.contains(group.group) {
            ForEach(group.drafts, id: \.self) { draft in
                if let label = store.draftLabels[draft] {
                    SidebarDraftRow(
                        store: store, row: SidebarRow(group: group.group, item: .newSession(draft)), label: label)
                }
            }
            sessionRows(group.sessions, in: group.group)
        }
    }

    // groupHeading is a workspace group's heading: a chevron when it lists any
    // draft or session, and outside Archived the workspace's menu.
    private func groupHeading(_ group: ShownGroup) -> some View {
        let archived = group.group == .archivedWorkspace(group.workspace.id)
        let open = !store.collapsed.contains(group.group)
        return GroupHeading(
            open: group.drafts.isEmpty && group.sessions.isEmpty ? nil : open,
            identifier: archived ? "archived-workspace-\(group.workspace.id)" : "workspace-\(group.workspace.id)",
            toggle: { toggle(group.group) }
        ) {
            Text(group.workspace.name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
        }
        .contextMenu {
            if !archived {
                WorkspaceMenu(store: store, workspace: group.workspace.id, openNewSession: openNewSession)
            }
        }
    }

    // sessionRows lists each session with the children sidebarEntries shows
    // beneath it, a step further in for each level. A session with children
    // has a chevron that opens and closes its family.
    private func sessionRows(_ nodes: [SessionNode], in group: SidebarGroup) -> some View {
        ForEach(sidebarEntries(nodes, in: group, open: store.openFamilies)) { entry in
            let family = entry.hasChildren ? store.openFamilies.contains(entry.row) : nil
            SidebarSessionRow(
                store: store, row: entry.row, session: entry.session, depth: entry.depth, family: family,
                toggle: { toggleFamily(entry.row) })
        }
    }

    private func toggleFamily(_ row: SidebarRow) {
        let closing = store.openFamilies.contains(row)
        withAnimation(.easeInOut(duration: closing ? 0.225 : 0.3)) {
            store.toggleFamily(row)
        }
    }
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

extension SidebarSection {
    var systemImage: String {
        switch self {
        case .workspaces: "folder"
        case .active: "bolt"
        case .archived: "archivebox"
        }
    }
}

extension OxKit.Link {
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
        Divider()
        Button("Remove Workspace…") { store.askToRemoveWorkspace(workspace) }
            .disabled(!store.canRemoveWorkspace(workspace))
    }
}

// SessionActions are a session's actions, in its context menu and in the
// Session menu: Pin or Unpin, Rename, Archive or Unarchive, and Delete. A
// context menu lists only what applies to its session, so a child's leaves out
// Pin and Rename.
struct SessionActions: View {
    let store: Store
    let session: String?
    var inContextMenu = false

    var body: some View {
        let current = session.flatMap { store.listing?.sessions[$0] }
        if !inContextMenu || current?.parentID == nil {
            if current?.pinned == true {
                ActionButton("Unpin", on: session, can: store.canPin, act: store.unpin)
            } else {
                ActionButton("Pin", on: session, can: store.canPin, act: store.pin)
            }
            ActionButton("Rename…", on: session, can: store.canRename, act: store.askToRename)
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

// GroupHeading is a row that heads a group in the sidebar: its label, then a
// chevron, down while the group shows and right while it is hidden. A click or
// tap anywhere on it shows or hides the group, and it never selects. A group
// with nothing to show, whose open is nil, has no chevron and does not toggle.
private struct GroupHeading<Label: View>: View {
    let open: Bool?
    let identifier: String
    let toggle: () -> Void
    @ViewBuilder let label: Label
    var body: some View {
        HStack(spacing: 6) {
            label
            if let open { Chevron(open: open).foregroundStyle(.secondary) }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(open == nil ? [] : .isButton)
        .accessibilityValue(open.map { $0 ? "Expanded" : "Collapsed" } ?? "")
        .accessibilityAction(.default) { if open != nil { toggle() } }
        .accessibilityIdentifier(identifier)
        .contentShape(Rectangle())
        .onTapGesture { if open != nil { toggle() } }
        .selectionDisabled()
        .sidebarRow()
    }
}

// Chevron points down while its group or family shows and right while it is
// hidden.
private struct Chevron: View {
    let open: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .font(chevronFont)
            .rotationEffect(.degrees(open ? 90 : 0))
            .frame(width: trailingColumn)
    }

#if os(macOS)
    private let chevronFont = Font.caption.weight(.semibold)
#else
    private let chevronFont = Font.footnote.weight(.semibold)
#endif
}

extension View {
    // sidebarRow draws a sidebar row with no background or separator.
    func sidebarRow() -> some View {
#if os(macOS)
        listRowBackground(Color.clear).background(SidebarTable())
#else
        listRowBackground(Color.clear).listRowSeparator(.hidden)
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
    let toggle: () -> Void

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
            .listRowInsets(.vertical, 0)
#endif
    }

    // label sets a child's title a size smaller than its parent's.
    private var label: some View {
        SessionRow(
            session: session, unread: store.isUnread(session.id), indent: CGFloat(depth) * childIndent,
            family: family, toggle: toggle
        ).equatable()
            .font(depth > 0 ? .callout : nil)
    }

    // childIndent steps each child in from its parent.
#if os(macOS)
    private let childIndent: CGFloat = 20
#else
    private let childIndent: CGFloat = 24
#endif
}

// SidebarDraftRow is a new-session draft's row: the first line of the draft's
// prompt in line with the session titles, and the draft icon, as Mail marks
// its Drafts mailbox, in the column of session marks.
private struct SidebarDraftRow: View {
    let store: Store
    let row: SidebarRow
    let label: String

    var body: some View {
#if os(macOS)
        content
            .tag(row)
            .sidebarRow()
#else
        NavigationLink(value: row) { content }
            .navigationLinkIndicatorVisibility(.hidden)
            .contextMenu { DraftActions(store: store, draft: row.item.id) }
            .tag(row)
            .sidebarRow()
            .listRowInsets(.vertical, 0)
#endif
    }

    private var content: some View {
        HStack(spacing: 12) {
            FadingText(text: label)
                .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "doc").foregroundStyle(.secondary)
                .frame(minWidth: trailingColumn, alignment: .trailing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue("Draft")
        .accessibilityIdentifier("draft")
    }
}

// trailingColumn is the width of a row's mark and of a heading's chevron.
private let trailingColumn: CGFloat = 16

// Shimmer sweeps a band of the secondary label color across text from its
// leading to its trailing edge, pauses, and repeats while active. The band
// dims text in dark mode and lightens it in light mode. Every shimmer keeps
// the same clock, so the rows sweep together. Reduce Motion stops it.
private struct Shimmer: ViewModifier {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // halfBand is half the band's width, as a fraction of the text's width.
    private let halfBand = 0.3
    private let sweep = 1.4
    private let pause = 1.2

    func body(content: Content) -> some View {
        if active && !reduceMotion {
            TimelineView(.animation) { context in
                let x = position(at: context.date)
                content.foregroundStyle(
                    LinearGradient(
                        colors: [.primary, .secondary, .primary],
                        startPoint: UnitPoint(x: x - halfBand, y: 0.5),
                        endPoint: UnitPoint(x: x + halfBand, y: 0.5)))
            }
        } else {
            content
        }
    }

    // position is the band's center at date, as a fraction of the text's
    // width, eased in and out from off the leading edge to off the trailing
    // edge, where it waits out the pause.
    private func position(at date: Date) -> CGFloat {
        let t = min(date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: sweep + pause) / sweep, 1)
        let eased = t * t * (3 - 2 * t)
        return -halfBand + eased * (1 + 2 * halfBand)
    }
}

// StatusDot is the small circle that shows a tool call's state, filled or
// outlined in the state's color.
struct StatusDot: View {
    let filled: Bool
    let color: Color

    var body: some View {
        Image(systemName: filled ? "circle.fill" : "circle")
            .font(.system(size: 7, weight: .semibold))
            .foregroundStyle(color)
    }
}

// SessionRow is a session's row, with the chevron that shows or hides its
// children when it has one.
struct SessionRow: View, Equatable {
    let session: Session
    // unread is whether the row marks the session's latest turn unread.
    let unread: Bool
    // indent steps the title in from the row's leading edge.
    var indent: CGFloat = 0
    var family: Bool? = nil
    var toggle: () -> Void = {}

    nonisolated static func == (a: SessionRow, b: SessionRow) -> Bool {
        a.session == b.session && a.unread == b.unread && a.indent == b.indent && a.family == b.family
    }

    // A pinned session's title is bold. The title and its chevron take the
    // row's width up to the mark.
    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 6) {
                label
                if let family {
                    // A plain button takes its own click or tap, so the row
                    // neither selects nor opens the session.
                    Button(action: toggle) {
                        Chevron(open: family).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(family ? "Hide Child Sessions" : "Show Child Sessions")
                }
            }
            .padding(.leading, indent)
            .frame(maxWidth: .infinity, alignment: .leading)
            Group { trailing }
                .frame(minWidth: trailingColumn, alignment: .trailing)
                .accessibilityHidden(true)
        }
    }

    private var label: some View {
        FadingText(text: session.label)
        .fontWeight(session.pinned || mark.calls ? .bold : nil)
        .modifier(Shimmer(active: mark.calls))
        // VoiceOver reads the label, then the status the icons show.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(session.label)
        .accessibilityValue(status)
        .accessibilityIdentifier("session-\(session.id)")
    }

    private var mark: SessionMark { sessionMark(session, unread: unread) }

    // trailing shows the session's mark: an orange exclamation mark while it
    // waits on the user, a spinner while it runs, a speech bubble in the
    // accent color while unread, a clock while background work runs, and
    // otherwise the time since it was created.
    @ViewBuilder private var trailing: some View {
        switch mark {
        case .waiting: Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange)
        case .running: ProgressView().controlSize(spinnerSize)
        case .unread: Image(systemName: "bubble.left.fill").foregroundStyle(Color.accentColor)
        case .background: Image(systemName: "clock").foregroundStyle(.secondary)
        case .age: age
        }
    }

    private var age: some View {
        TimelineView(.everyMinute) { context in
            Text(shortAge(since: session.createdAt, now: context.date))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
    }

#if os(macOS)
    private let spinnerSize = ControlSize.small
#else
    private let spinnerSize = ControlSize.regular
#endif

    private var status: String {
        let state =
            if session.archived {
                "Archived"
            } else {
                switch session.state {
                case .running: "Running"
                case .requiresAction: "Waiting on you"
                case .background: "Idle, background work running"
                case .idle, .parked: "Idle"
                }
            }
        return state + (unread ? ", Unread" : "") + (session.pinned ? ", Pinned" : "")
    }
}

// FadingText sets text on one line, and fades its end out when the width it
// is offered cuts it short.
private struct FadingText: View {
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
// SidebarTop is the index of the shown group at the top of the sidebar's
// list.
@MainActor @Observable final class SidebarTop {
    var group = 0
}

extension EnvironmentValues {
    @Entry var sidebarTop: SidebarTop?
}

// SidebarTable sets up the table it sits in. The table refuses keyboard focus
// when clicked: the sidebar is used with the pointer, and a table without
// focus draws its selection gray rather than in the accent color. And its
// TopGroup reports the group at its top to sidebarTop.
private struct SidebarTable: NSViewRepresentable {
    @Environment(\.sidebarTop) private var top

    // Hidden, the view stays out of hit testing, which would otherwise find
    // it in place of the row's title.
    func makeNSView(context: Context) -> Finder {
        let view = Finder()
        view.isHidden = true
        return view
    }
    func updateNSView(_ view: Finder, context: Context) {
        guard view.top !== top else { return }
        view.top = top
        view.report()
    }

    final class Finder: NSView {
        weak var top: SidebarTop?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            report()
        }

        func report() {
            var view = superview
            while let current = view, !(current is NSTableView) { view = current.superview }
            guard let table = view as? NSOutlineView else { return }
            table.refusesFirstResponder = true
            if let top { TopGroup.of(table).top = top }
        }
    }
}

// TopGroup follows a sidebar table's scrolling and reports the index of the
// group at its top: the number of group headings scrolled up to or past the
// top of the visible rows. The first group has no heading in the list, only
// an empty group row.
@MainActor private final class TopGroup: NSObject {
    weak var top: SidebarTop? {
        didSet { if top !== oldValue { update() } }
    }
    private weak var table: NSOutlineView?
    nonisolated(unsafe) private static var key = 0

    static func of(_ table: NSOutlineView) -> TopGroup {
        if let found = objc_getAssociatedObject(table, &key) as? TopGroup { return found }
        let topGroup = TopGroup(table)
        objc_setAssociatedObject(table, &key, topGroup, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return topGroup
    }

    private init(_ table: NSOutlineView) {
        self.table = table
        super.init()
        table.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(
            self, selector: #selector(update), name: NSView.frameDidChangeNotification, object: table)
        if let clip = table.enclosingScrollView?.contentView {
            clip.postsBoundsChangedNotifications = true
            NotificationCenter.default.addObserver(
                self, selector: #selector(update), name: NSView.boundsDidChangeNotification, object: clip)
        }
    }

    @objc private func update() {
        guard let table, let clip = table.enclosingScrollView?.contentView else { return }
        let edge = clip.bounds.minY + clip.contentInsets.top
        var passed = 0
        for row in 0..<table.numberOfRows {
            let rect = table.rect(ofRow: row)
            guard rect.minY <= edge + 1 else { break }
            if rect.height > 0, let item = table.item(atRow: row),
                table.delegate?.outlineView?(table, isGroupItem: item) == true
            {
                passed += 1
            }
        }
        if let top, top.group != passed { top.group = passed }
    }
}
#endif
