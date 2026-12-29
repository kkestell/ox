import OxKit
import SwiftUI

// SidebarView lists top-level sessions in one of three sections, which a
// segmented control in the toolbar switches between: only the active ones,
// every workspace's by name, and the archived ones by workspace.
// Active and Workspaces list each workspace's drafts above its sessions.
// Each workspace, draft, and session has a menu of actions.
struct SidebarView: View {
    let store: Store
    let addWorkspace: () -> Void
    let openNewSession: (String) -> Void
    // barHeight is how much of the screen's top is over the iPhone's list.
    @State private var barHeight: CGFloat = 0

    var body: some View {
        let groups = store.shownGroups
        let selected = store.selectedRow
        List(selection: Binding(get: { store.selectedRow }, set: { store.select(row: $0) })) {
            if store.listing != nil {
                PullRequestsRow(count: store.pullRequests?.needing ?? 0, selected: selected == .pullRequests)
                    .reportsTop(SidebarRow.pullRequests, to: store, under: barHeight)
            }
            ForEach(groups, id: \.id) { group in
                groupHeading(group)
                    // The pull requests stand apart from the workspaces.
                    .padding(.top, group.id == groups.first?.id ? 8 : 0)
                    .reportsTop(group.id, to: store, under: barHeight)
                groupRows(group, selected: selected)
            }
        }
        .listStyle(.sidebar)
        .task(id: store.directories) { await store.survey(store.directories) }
        .toolbar {
#if os(macOS)
            ToolbarItem { sectionPicker }
            ToolbarItem {
                Button(action: addWorkspace) { Label("Add Workspace", systemImage: "folder.badge.plus") }
                    .help("Add Workspace")
                    .disabled(!store.canAddWorkspace)
            }
#else
            ToolbarItem(placement: .principal) { sectionPicker }
#endif
        }
        .overlay {
            if groups.isEmpty, let empty = emptySection {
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
        .onScrollGeometryChange(for: CGFloat.self, of: \.contentInsets.top) { barHeight = $1 }
        .modifier(StartsAtTop(store: store))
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
                case .pullRequests: EmptyView()
                }
            }
        }
#else
        .overlay {
            if store.listing == nil { NoListing(store: store, title: "Can’t Connect to Computer") }
        }
#endif
    }

    // emptySection says that the shown section lists nothing.
    private var emptySection: String? {
        guard store.listing != nil else { return nil }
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

    // groupRows lists what a workspace's group shows beneath its heading,
    // which the user opens and closes under Workspaces and Active together and
    // under Archived apart from them.
    @ViewBuilder private func groupRows(_ group: ShownGroup, selected: SidebarRow?) -> some View {
        if !store.collapsed.contains(group.group) {
            ForEach(group.drafts, id: \.self) { draft in
                if let label = store.draftLabels[draft] {
                    let row = SidebarRow(group: group.group, item: .newSession(draft))
                    SidebarDraftRow(store: store, draft: draft, row: row, label: label, selected: row == selected)
                        .reportsTop(draft, to: store, under: barHeight)
                }
            }
            sessionRows(group, selected: selected)
        }
    }

    // A workspace heading toggles its rows, starts a session, and offers the
    // workspace menu.
    private func groupHeading(_ group: ShownGroup) -> some View {
        let archived = group.group == .archivedWorkspace(group.workspace.id)
        let open = !store.collapsed.contains(group.group)
        return GroupHeading(
            name: group.label,
            place: store.place(of: group.workspace.path),
            open: group.isEmpty ? nil : open,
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
    private func sessionRows(_ group: ShownGroup, selected: SidebarRow?) -> some View {
        let home = store.place(of: group.workspace.path)?.checkout.path
        return ForEach(sidebarEntries(group.sessions, in: group.group, open: store.openFamilies)) { entry in
            let family = entry.hasChildren ? store.openFamilies.contains(entry.row) : nil
            // One that works in another checkout than its workspace shows the
            // state of that.
            let place = entry.session.archived ? nil : store.place(of: entry.session.directory)
            SidebarSessionRow(
                store: store, row: entry.row, session: entry.session,
                place: place?.checkout.path == home ? nil : place, depth: entry.depth, family: family,
                selected: entry.row == selected, toggle: { toggleFamily(entry.row) })
                .reportsTop(entry.id, to: store, under: barHeight)
        }
    }

    private func toggleFamily(_ row: SidebarRow) {
        withAnimation(.disclosure(opening: !store.openFamilies.contains(row))) {
            store.toggleFamily(row)
        }
    }
}

extension View {
    // reportsTop tells store when the row, whose ID in the list is id, comes to
    // the top of the iPhone's sidebar, half a row under the bar.
    fileprivate func reportsTop(_ id: some Hashable, to store: Store, under barHeight: CGFloat) -> some View {
#if os(macOS)
        self
#else
        // On the row itself, onGeometryChange would undo its list styling.
        background {
            Color.clear.onGeometryChange(for: Bool.self) { row in
                let (frame, top) = (row.frame(in: .global), barHeight + rowHeight / 2)
                return frame.minY <= top && top < frame.maxY
            } action: { isTop in
                if isTop { store.sidebarTop = id }
            }
        }
#endif
    }
}

#if os(iOS)
// StartsAtTop starts a list at the store's top row, unless that is the first,
// that of the pull requests, which has a margin over it. A List ignores a
// ScrollPosition.
private struct StartsAtTop: ViewModifier {
    let store: Store
    // The list appears again each time a session over it closes.
    @State private var started = false

    func body(content: Content) -> some View {
        ScrollViewReader { list in
            content.onAppear {
                if !started, let top = store.sidebarTop, AnyHashable(top) != AnyHashable(SidebarRow.pullRequests) {
                    list.scrollTo(top, anchor: .top)
                }
                started = true
            }
        }
    }
}
#endif

extension Store {
    // reconnecting is whether what shows is from before the link went down.
    var reconnecting: Bool { listing != nil && !link.isUp }
}

struct ConnectingLabel: View {
    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text("Connecting…")
        }
        .font(.callout)
        .foregroundStyle(.secondary)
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
    let openNewSession: (String) -> Void

    var body: some View {
        Button("New Session") { openNewSession(workspace) }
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
        Divider()
        ActionButton("Delete Session…", role: .destructive, on: session, can: store.canDelete, act: store.askToDelete)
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
    let role: ButtonRole?
    let target: Target?
    let can: @MainActor (Target) -> Bool
    let act: @MainActor (Target) -> Void

    init(
        _ title: String, role: ButtonRole? = nil, on target: Target?,
        can: @escaping @MainActor (Target) -> Bool,
        act: @escaping @MainActor (Target) -> Void
    ) {
        self.title = title
        self.role = role
        self.target = target
        self.can = can
        self.act = act
    }

    var body: some View {
        Button(title, role: role) { if let target { act(target) } }
            .disabled(!(target.map(can) ?? false))
    }
}

// GroupHeading is a workspace's heading. Its name toggles the group, which an
// empty one has no need of, and the button at its end starts a session there.
private struct GroupHeading: View {
    let name: String
    let place: Place?
    let open: Bool?
    let identifier: String
    let canNewSession: Bool
    let toggle: () -> Void
    // newSession is nil in the archive, which lists no new sessions.
    let newSession: (() -> Void)?

    private var changed: Bool { place?.checkout.changed == true }

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 6) {
                Text(name).italic(changed).lineLimit(1).help(changed ? uncommitted : "")
                if let open { Chevron(open: open) }
            }
            .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if open != nil { toggle() } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(open == nil ? .isHeader : [.isHeader, .isButton])
            .accessibilityValue(
                ((open.map { [$0 ? "Expanded" : "Collapsed"] } ?? []) + (changed ? [uncommitted] : []))
                    .joined(separator: ", "))
            .accessibilityAction(.default) { if open != nil { toggle() } }
            .accessibilityIdentifier(identifier)
            if let place { UnmergedMark(place: place) }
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
    // place is the session's checkout, when that isn't its workspace's.
    let place: Place?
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
            session: session, unread: store.isUnread(session.id), place: place, indent: CGFloat(depth) * childIndent,
            family: family, toggle: toggle
        ).equatable()
    }
}

// The sizes of the web app's sidebar. On iPhone, text and icons
// follow the user's text size.
#if os(macOS)
private let rowHeight: CGFloat = 32
// A Mac list insets its rows 16 points itself.
private let rowInset: CGFloat = 0
let leadWidth: CGFloat = 18
let rowFont = Font.body
private let headingFont = Font.callout
let iconFont = Font.body
#else
private let rowHeight: CGFloat = 44
private let rowInset: CGFloat = 16
let leadWidth: CGFloat = 22
let rowFont = Font.callout
private let headingFont = Font.subheadline
let iconFont = Font.subheadline
#endif

// childIndent steps each child session in from its parent.
private let childIndent: CGFloat = 16

// PullRequestsRow shows the pull requests, with how many need the user.
private struct PullRequestsRow: View {
    let count: Int
    let selected: Bool

    var body: some View {
#if os(macOS)
        content
            .tag(SidebarRow.pullRequests)
            .sidebarRow(selected: selected)
#else
        NavigationLink(value: SidebarRow.pullRequests) { content }
            .navigationLinkIndicatorVisibility(.hidden)
            .tag(SidebarRow.pullRequests)
            .sidebarRow(selected: selected)
#endif
    }

    private var content: some View {
        HStack(spacing: 6) {
            LeadIcon(symbol: "arrow.triangle.pull")
                .frame(width: leadWidth)
                .accessibilityHidden(true)
            Text("Pull Requests").lineLimit(1)
        }
        .font(rowFont)
        .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
        .badge(count)
        .accessibilityIdentifier("pull-requests")
    }
}

// Drafts share the session rows' lead and title columns.
private struct SidebarDraftRow: View {
    let store: Store
    let draft: String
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
            .contextMenu { DraftActions(store: store, draft: draft) }
            .tag(row)
            .sidebarRow(selected: selected)
#endif
    }

    private var content: some View {
        HStack(spacing: 6) {
            LeadIcon(symbol: "doc").frame(width: leadWidth)
            FadingText(text: label).foregroundStyle(AdaptiveColor.secondary)
        }
        .font(rowFont)
        .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue("Draft")
        .accessibilityIdentifier("draft")
    }
}

// UnmergedMark is the mark of a checkout with commits its default branch
// lacks: how many.
private struct UnmergedMark: View {
    let place: Place

    var body: some View {
        if let unmerged = place.unmerged {
            Text(verbatim: "↑\(place.checkout.unmerged)")
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(AdaptiveColor.secondary)
                .help(unmerged)
                .accessibilityLabel(unmerged)
        }
    }
}

// uncommitted is what a title in italics says.
private let uncommitted = "Uncommitted changes"

// StatusIcon is a session row's lead: an icon for what its agent does, or a
// hand for a call that waits for approval.
struct StatusIcon: View {
    let session: Session

    var body: some View {
        Group {
            if session.asking {
                Image(systemName: "hand.raised").foregroundStyle(AdaptiveColor.waiting)
            } else {
                switch session.state {
                case .starting, .working, .interrupting, .stopping:
                    // A ProgressView on a Mac takes no color.
                    Image(systemName: "progress.indicator")
                        .symbolEffect(.variableColor.iterative, options: .repeat(.continuous))
                        .foregroundStyle(AdaptiveColor.success)
                case .ready: Image(systemName: "bubble").foregroundStyle(AdaptiveColor.secondary)
                case .stopped: Image(systemName: "moon").foregroundStyle(AdaptiveColor.idle)
                }
            }
        }
        .font(iconFont)
    }
}

// LeadIcon is the lead of a row that stands for no session yet.
struct LeadIcon: View {
    let symbol: String

    var body: some View {
        Image(systemName: symbol).font(iconFont).foregroundStyle(AdaptiveColor.secondary)
    }
}

// SessionRow is a session's row, with the chevron that shows or hides its
// children when it has one.
struct SessionRow: View, Equatable {
    let session: Session
    // unread is whether the row shows the session's latest turn unread.
    let unread: Bool
    // place is the session's checkout, when the row shows the state of that.
    var place: Place? = nil
    // indent steps the row's content in from its leading edge.
    var indent: CGFloat = 0
    var family: Bool? = nil
    var toggle: () -> Void = {}

    nonisolated static func == (a: SessionRow, b: SessionRow) -> Bool {
        a.session == b.session && a.unread == b.unread && a.place == b.place && a.indent == b.indent && a.family == b.family
    }

    var body: some View {
        ProcessCount(starts: session.processStarts) { processes in
            row(processes: processes)
        }
    }

    private var changed: Bool { place?.checkout.changed == true }
    private var scheduled: Bool { !session.jobs.isEmpty && !session.archived }

    private func row(processes: Int) -> some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                StatusIcon(session: session)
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
                if let place { UnmergedMark(place: place) }
                if processes > 0 {
                    Image(systemName: "apple.terminal").font(iconFont).foregroundStyle(AdaptiveColor.secondary)
                }
                if scheduled {
                    Image(systemName: "clock").font(iconFont).foregroundStyle(AdaptiveColor.secondary)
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
            .italic(changed)
            // Dim unless the user has something to see or answer.
            .foregroundStyle(unread || session.asking ? AnyShapeStyle(.primary) : AnyShapeStyle(AdaptiveColor.secondary))
            .help(note)
            // VoiceOver reads the label, then what the icons and the title's look show.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(session.label)
            .accessibilityValue(
                ([status, note, place?.unmerged ?? ""]
                    + [processes > 0 ? "Has active shell commands" : "", scheduled ? "Has scheduled jobs" : ""])
                    .filter { !$0.isEmpty }
                    .joined(separator: ", "))
            .accessibilityIdentifier("session-\(session.id)")
    }

    // note is what the title's look says.
    private var note: String {
        ((unread ? ["Unread"] : []) + (changed ? [uncommitted] : [])).joined(separator: ", ")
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
// when clicked. The lists beside a session are used with the pointer, and a
// table without focus draws its selection gray rather than in the accent color.
struct RefusesFirstResponder: NSViewRepresentable {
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
