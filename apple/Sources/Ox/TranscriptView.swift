import OxKit
import QuickLook
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label,
// with the composer beneath it. Images dropped on it attach to the composer's
// prompt, and a stored image the user opens shows in Quick Look. With a
// new-session draft selected, it shows the draft. The Files button shows the
// session's file tree: on the Mac in the inspector, with the files opened from
// it in tabs beside the chat's, and on iPhone pushed over the session, with
// the file opened from it pushed over the tree. The Processes button shows
// the session's shell processes the same way: in the inspector in place of
// the file tree, or pushed over the session.
struct DetailView: View {
    let store: Store
#if os(macOS)
    // InspectorPanel is what the inspector shows.
    enum InspectorPanel { case files, processes }
    // panel is the inspector's panel, nil while it is closed. The store
    // lists files only while it is .files.
    @State private var panel: InspectorPanel?
    @State private var chatHost = ChatHost()

    private func showing(_ shown: InspectorPanel) -> Binding<Bool> {
        Binding(get: { panel == shown }, set: { panel = $0 ? shown : nil })
    }
#else
    @State private var route: [DetailRoute] = []
#endif

    var body: some View {
#if os(macOS)
        // The inspector hangs off one container, so it keeps its width as
        // the panes change.
        PanesView(store: store) {
            if let draft = store.shownNewSession, let catalog = store.catalog {
                DraftView(store: store, draft: draft, catalog: catalog)
            } else {
                sessionView
            }
        }
        .sessionTitle(store.shownNewSession != nil ? "New Session" : session?.label ?? "Ox")
        .navigationSubtitle(activeFolder)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                ProcessCount(starts: session?.processStarts ?? []) { count in
                    Toggle(isOn: showing(.processes)) {
                        ProcessesButtonLabel(count: count)
                    }
                }
                .help("Processes")
                .accessibilityIdentifier("processes")
                .disabled(session == nil)
            }
            ToolbarItem(placement: .primaryAction) {
                Toggle(isOn: showing(.files)) {
                    Label("Files", systemImage: "folder")
                }
                .help("Files")
                .accessibilityIdentifier("files")
                .disabled(store.selection == nil)
            }
        }
        // The inspector is an inner split beside the transcript, and the
        // detail column's minimum width counts the inspector's width. Its
        // maximum keeps that minimum bounded, so the window's split views
        // settle when the sidebar or inspector opens or closes, the window
        // resizes, or the divider moves.
        .inspector(isPresented: Binding(get: { panel != nil }, set: { if !$0 { panel = nil } })) {
            Group {
                switch panel {
                case .files: FileTreeView(store: store)
                case .processes: ProcessesView(store: store)
                case nil: EmptyView()
                }
            }
            .inspectorColumnWidth(min: 200, ideal: 260, max: 400)
        }
        .onAppear { if store.showingFileTree { panel = .files } }
        .onChange(of: panel) { store.setFileTreeShown(panel == .files) }
#else
        NavigationStack(path: $route) {
            Group {
                if let draft = store.shownNewSession, let catalog = store.catalog {
                    DraftView(store: store, draft: draft, catalog: catalog)
                } else {
                    sessionView
                }
            }
            .toolbar {
                if let session {
                    ToolbarItem(placement: .topBarTrailing) {
                        ProcessCount(starts: session.processStarts) { count in
                            NavigationLink(value: DetailRoute.processes) {
                                ProcessesButtonLabel(count: count)
                            }
                        }
                    }
                }
                if store.selection != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink(value: DetailRoute.tree) {
                            Label("Files", systemImage: "folder")
                        }
                    }
                }
            }
            .navigationDestination(for: DetailRoute.self) { route in
                switch route {
                case .tree:
                    FileTreeView(store: store)
                        .onAppear { store.setFileTreeShown(true) }
                        .onDisappear { store.setFileTreeShown(false) }
                case .file(let path): FileView(store: store, path: path)
                case .processes:
                    ProcessesView(store: store)
                        .navigationTitle("Processes")
                        .navigationBarTitleDisplayMode(.inline)
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            ReconnectingLabel(store: store)
        }
        .onChange(of: store.selection) { route = [] }
#endif
    }

    private var sessionView: some View {
#if os(macOS)
        SessionHostingView(store: store, host: chatHost)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea(.container, edges: .top)
#else
        SessionContent(store: store, openFile: { route.append(.file($0)) }).sessionTitle(session?.label ?? "Ox")
#endif
    }

    private var session: Session? {
        store.selectedSession.flatMap { store.listing?.sessions[$0] }
    }

#if os(macOS)
    // activeFolder is the absolute path of the folder that holds the file
    // the active group shows, which is relative to the session's directory
    // or else absolute, and empty while it shows the chat.
    private var activeFolder: String {
        guard case .file(let path) = store.panes.activeTab else { return "" }
        if path.hasPrefix("/") {
            let parent = path[..<path.lastIndex(of: "/")!]
            return parent.isEmpty ? "/" : String(parent)
        }
        let directory = store.selectedSession.flatMap { store.listing?.sessions[$0]?.directory }
            ?? store.shownWorkspaces.first { $0.id == store.shownNewSession?.form.workspaceID }?.path
        guard let directory else { return "" }
        return URL(filePath: directory).appending(path: path).deletingLastPathComponent().path
    }
#endif
}

#if os(macOS)
// ChatHost holds the session's hosting view while the chat's tab moves
// between groups or hides behind another tab, so the transcript keeps its
// scroll position and opened rows.
@MainActor private final class ChatHost {
    private var view: NSHostingView<SessionContent>?

    func view(_ store: Store) -> NSHostingView<SessionContent> {
        if let view { return view }
        let view = NSHostingView(rootView: SessionContent(store: store, openFile: { store.showFile($0) }))
        view.sizingOptions = []
        self.view = view
        return view
    }
}

// The split view assigns the detail its size. Keep the transcript's
// content-driven layout and transactions out of the window's view graph.
// Each placement of the chat gets a container of its own, which takes the
// one hosting view from wherever it was.
private struct SessionHostingView: NSViewRepresentable {
    let store: Store
    let host: ChatHost

    func makeNSView(context: Context) -> ChatContainer {
        let container = ChatContainer()
        let view = host.view(store)
        view.frame = container.bounds
        view.autoresizingMask = [.width, .height]
        container.addSubview(view)
        return container
    }

    func updateNSView(_ container: ChatContainer, context: Context) {}
}

// ChatContainer focuses the prompt each time the chat comes on screen, as
// its tab is shown or moved. The prompt focuses itself when first made.
private final class ChatContainer: NSView {
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, let prompt = Self.prompt(in: self) else { return }
        window.makeFirstResponder(prompt)
    }

    private static func prompt(in view: NSView) -> PromptTextView? {
        view as? PromptTextView ?? view.subviews.lazy.compactMap(prompt).first
    }
}
#endif

// SessionContent is the selected session's transcript and composer. A file
// link in the transcript opens through openFile: on the Mac in a tab, and on
// iPhone pushed over the session.
private struct SessionContent: View {
    let store: Store
    let openFile: (String) -> Void

    var body: some View {
        let session = session
        let dropAttachment: (@MainActor () -> AttachmentCompletion)? = if let session, composing, !session.archived {
            { store.beginAttachment(session.id) }
        } else { nil }
        return VStack(spacing: 0) {
            content
                .safeAreaBar(edge: .bottom) {
                    if let session, composing {
                        ComposerView(store: store, session: session.id)
                            // Each session gets its own editor, which takes focus
                            // as soon as the session is selected.
                            .id(session.id)
                    }
                }
            if let session, composing {
                StatusLine {
                    SettingsMenus(store: store, session: session.id, harness: session.harness)
                        .disabled(session.archived)
                        .opacity(session.archived ? 0.5 : 1)
                    if !session.archived {
                        Spacer(minLength: 0)
                        UsageStatus(windows: store.usage(session.id), context: store.context(session.id))
                    }
                }
            }
        }
        .droppingImages(beginAttachment: dropAttachment)
        .quickLookPreview(Binding(get: { store.shownImage }, set: { if $0 == nil { store.dismissImage() } }))
        .environment(store)
        .environment(\.openURL, OpenURLAction { url in
            guard let path = FileLinks.file(url) else { return .systemAction }
            openFile(path)
            return .handled
        })
    }

    private var session: Session? {
        store.selectedSession.flatMap { store.listing?.sessions[$0] }
    }

    // composing is whether a transcript shows or loads, which the composer
    // sits under. It stays through the load, so selecting a session does not
    // take the composer away and bring it back.
    private var composing: Bool {
        switch store.transcript {
        case .live, .loading: true
        default: false
        }
    }

    private var awaiting: Set<String> { session.map { store.awaiting($0.id) } ?? [] }

    @ViewBuilder private var content: some View {
        if store.listing == nil {
            NoListing(store: store, title: "Can’t Connect to oxd")
        } else if let shown = store.transcript.shown {
            // One view shows the session across a reload, so its scroll
            // position and opened rows stay.
            TranscriptView(
                transcript: shown.transcript, awaiting: awaiting,
                acting: store.chat(shown.id).acting, oxTools: store.oxTools,
                links: store.listing?.fileLinks(shown.id), directory: store.listing?.sessions[shown.id]?.directory,
                workingSince: store.workingSince(shown.id))
                .id(shown.id)
        } else {
            switch store.transcript {
            case .none:
                ContentUnavailableView("No Session Selected", systemImage: "bubble.left.and.bubble.right")
            case .loading, .live:
                // The loading view fills the detail, so the composer under
                // it stays at the bottom.
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(_, let message):
                ContentUnavailableView(
                    "Can’t Load Session", systemImage: "exclamationmark.triangle", description: Text(message))
            }
        }
    }
}

// DraftView is a new-session draft: an empty transcript that shows the prompt
// being created, titled New Session, and the composer with the new session's
// settings, under a row that chooses its workspace. Images dropped
// on it attach to the draft's prompt.
private struct DraftView: View {
    let store: Store
    let draft: NewSession
    let catalog: Catalog
    @State private var transcript = LiveTranscript()

    var body: some View {
        VStack(spacing: 0) {
            TranscriptView(
                transcript: transcript,
                pending: store.chat(draft.id).pendingPrompt, awaiting: [],
                acting: store.chat(draft.id).acting, oxTools: store.oxTools)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    DraftRows(store: store, draft: draft)
                }
                .safeAreaBar(edge: .bottom) {
                    ComposerView(store: store, session: draft.id)
                        // Each draft gets its own editor, which takes focus each
                        // time the draft appears.
                        .id(draft.id)
                }
            StatusLine {
                NewSessionMenus(store: store, draft: draft, catalog: catalog)
            }
        }
        .droppingImages { store.beginAttachment(draft.id) }
        .sessionTitle("New Session")
    }
}

// DraftRows are the draft's choices above the composer, as Codex shows
// them: the workspace, a row that opens a menu of its choices.
private struct DraftRows: View {
    let store: Store
    let draft: NewSession
    @Environment(\.addWorkspace) private var addWorkspace

    var body: some View {
        let form = draft.form
        let workspaces = store.shownWorkspaces
        VStack(alignment: .leading, spacing: 12) {
            Menu {
                Picker("Workspace", selection: newSessionBinding(store, draft, \.workspaceID)) {
                    ForEach(workspaces) { workspace in
                        Text(pickerLabel(workspace, among: workspaces)).tag(workspace.id)
                    }
                }
                .pickerStyle(.inline)
                Divider()
                Button("Add Workspace…", systemImage: "folder.badge.plus", action: addWorkspace.callAsFunction)
                    .disabled(!store.canAddWorkspace)
            } label: {
                row(workspaces.first { $0.id == form.workspaceID }
                    .map { pickerLabel($0, among: workspaces) } ?? "Workspace", systemImage: "folder")
            }
            .accessibilityIdentifier("draft-workspace")
        }
        .settingsMenuStyle()
        .disabled(store.creating(draft.id))
        .padding(.top, 12)
        .frame(maxWidth: 800, alignment: .leading)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
    }

    private func row(_ title: String, systemImage: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: systemImage).frame(width: 24)
            Text(title)
            Image(systemName: "chevron.up.chevron.down").font(.caption)
        }
        .foregroundStyle(.secondary)
    }
}

private extension View {
    @ViewBuilder func sessionTitle(_ title: String) -> some View {
#if os(macOS)
        navigationTitle(title)
#else
        navigationTitle(title).navigationBarTitleDisplayMode(.inline)
#endif
    }
}

// TranscriptView lays out the rows in the transcript's Window, every one of
// them, so the scroll view's content has its exact height. It opens at its
// bottom. While Follow follows, the view scrolls to its bottom whenever its
// content or its size changes. Scrolling up, opening a disclosure, or jumping
// to the top holds the view still, and it offers a button back to the bottom.
// Sending a prompt or answering an approval returns it to the bottom. A scroll
// that ends in the upper half of the content extends the window to earlier
// rows, and the view scrolls by the height they add, so the rows in view stay
// in place.
struct TranscriptView: View {
    let transcript: LiveTranscript
    // pending is a new-session draft's prompt on its way, before oxd has
    // the session.
    var pending: Outgoing? = nil
    // awaiting holds the tool calls whose approvals wait on the user.
    let awaiting: Set<String>
    // acting holds the IDs of the user's prompt on the way and answers on
    // the way. A new ID means the user acted.
    let acting: Set<String>
    // oxTools name Ox's MCP tools, which tool rows show by label.
    let oxTools: OxTools
    // links are the session's file links, nil when its paths open nothing,
    // and directory is its directory, which tool rows show paths relative
    // to.
    var links: FileLinks? = nil
    var directory: String? = nil
    // workingSince is when the running turn began, while the working row
    // shows.
    var workingSince: Date? = nil
    @State private var position = ScrollPosition()
    @State private var follow = Follow()
#if os(macOS)
    @State private var window = Window(minimum: 12)
#else
    @State private var window = Window()
#endif
    // expanded holds the ids of the reasoning, shell call, and message rows
    // the user opened, which stay open while their rows are outside the window.
    @State private var expanded: Set<Int> = []

    var body: some View {
        let rows = transcript.rows
        let start = window.start(of: rows.count)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(zip(start..., rows[start...])), id: \.1.id) { i, row in
                    ObservedRowView(
                        row: row, previous: i > 0 ? rows[i - 1] : nil,
                        oxTools: oxTools, links: links, directory: directory, awaiting: awaiting,
                        expanded: expanded.contains(row.id), setExpanded: { setExpanded(row.id, $0) })
                }
                if !transcript.queued.isEmpty || pending != nil {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(QueuedInput.list(transcript.queued)) { queued in
                            QueuedView(input: queued.input, gap: rows.isEmpty && queued.place == 0 ? 0 : 20)
                        }
                        if let pending {
                            QueuedView(
                                input: Input(messageID: nil, text: pending.text), attachments: pending.images,
                                gap: rows.isEmpty && transcript.queued.isEmpty ? 0 : 20)
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Queued input")
                }
                if let workingSince {
                    WorkingRow(since: workingSince).padding(.top, 20)
                }
            }
            .environment(\.fileLinks, links)
            .textSelection(.enabled)
            .padding(20)
            .frame(maxWidth: 800, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
#if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            if follow.keyboardShown() { position.scrollTo(edge: .bottom) }
        }
#endif
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .scrollPosition($position, anchor: .bottom)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(follow.holdsBottom ? .bottom : nil, for: .sizeChanges)
        .onChange(of: acting) { old, new in
            if !new.isSubset(of: old) { returnToBottom() }
        }
        .onChange(of: follow.holdsBottom) { _, holds in
            if holds { window.release(of: rows.count) } else { window.hold(of: rows.count) }
        }
        .onScrollGeometryChange(for: Follow.Place.self, of: place) { old, new in
            if follow.holdsBottom {
                var fitted = window
                fitted.fit(height: new.height, viewport: new.height - new.gap - new.top, of: rows.count)
                if fitted != window { window = fitted }
            }
            var next = follow
            let bottom = next.moved(from: old, to: new)
            if next != follow { follow = next }
            if bottom {
                position.scrollTo(edge: .bottom)
            } else if window.extending, let top = window.laidOut(from: old, to: new) {
                position.scrollTo(y: top)
            }
        }
        .onScrollPhaseChange { old, new, context in
            if new.byUser && !old.byUser {
                follow.began()
            } else if new == .idle {
                if follow.ended(gap: bottomGap(context.geometry)) {
                    returnToBottom()
                } else {
                    window.ended(at: place(context.geometry), of: rows.count)
                }
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if follow.rests {
                Button(action: returnToBottom) {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.title)
                        .symbolRenderingMode(.hierarchical)
                }
                .buttonStyle(.plain)
                .help("Scroll to Bottom")
                .accessibilityLabel("Scroll to Bottom")
                .padding(16)
            }
        }
    }

    // bottomGap is how far the content's bottom lies below the visible area.
    private func bottomGap(_ geometry: ScrollGeometry) -> Double {
        Double(geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY)
    }

    // place is where the view rests.
    private func place(_ geometry: ScrollGeometry) -> Follow.Place {
        Follow.Place(
            gap: bottomGap(geometry), top: Double(geometry.contentOffset.y + geometry.contentInsets.top),
            height: Double(geometry.contentSize.height))
    }

    // returnToBottom follows again and scrolls to the bottom edge.
    private func returnToBottom() {
        follow.returned()
        position.scrollTo(edge: .bottom)
    }

    // setExpanded opens or closes a reasoning, shell call, or message row. Opening
    // one holds the view still in the same update, so its content opens
    // below its header.
    private func setExpanded(_ id: Int, _ open: Bool) {
        if open {
            expanded.insert(id)
            follow.opened()
        } else {
            expanded.remove(id)
        }
    }
}

// WorkingRow is a spinner and the time since the turn began, ticking each
// second, while the turn runs with no tool call unfinished.
private struct WorkingRow: View {
    let since: Date

    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { context in
            let elapsed = formatElapsed(context.date.timeIntervalSince(since))
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(elapsed).monospacedDigit()
            }
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Working")
            .accessibilityValue(elapsed)
            .accessibilityIdentifier("row-working")
        }
    }
}

private extension Row.Kind {
    func isToolRow(_ ox: OxTools) -> Bool {
        switch self {
        case .shellCompletion: true
        case .tool(let tool): tool.sentMessage(ox) == nil
        default: false
        }
    }

    // accessibilityIdentifier names the row's kind for UI tests.
    func accessibilityIdentifier(_ ox: OxTools) -> String {
        switch self {
        case .input: "row-input"
        case .received: "row-received"
        case .inputImages: "row-input-images"
        case .reply, .replyTail: "row-reply"
        case .reasoning: "row-reasoning"
        case .tool(let tool): tool.sentMessage(ox) == nil ? "row-tool" : "row-sent-message"
        case .shellCompletion: "row-shell-completion"
        case .error: "row-error"
        }
    }
}

private extension ScrollPhase {
    // byUser is whether the user is moving the view, by hand or by the
    // momentum of a scroll they made.
    var byUser: Bool {
        switch self {
        case .tracking, .interacting, .decelerating: true
        case .idle, .animating: false
        @unknown default: false
        }
    }
}

// gap is the space above a row. A reply's chunks sit as far apart as the
// blocks within a chunk, and a run of tool rows stays compact.
private func gap(above row: Row, after previous: Row?, _ ox: OxTools) -> CGFloat {
    guard let previous, !row.isBlank else { return 0 }
    switch (previous.kind, row.kind) {
    case (.input, .inputImages(_, false)), (.received, .inputImages(_, false)): return 8
    case (.reply, .reply), (.reply, .replyTail): return 10
    default: return previous.kind.isToolRow(ox) && row.kind.isToolRow(ox) ? 8 : 20
    }
}

// Read the observable row here, not in the transcript's ForEach. A text
// delta does not rebuild the list, composer, or Session menu.
private struct ObservedRowView: View {
    let row: LiveRow
    let previous: LiveRow?
    let oxTools: OxTools
    let links: FileLinks?
    let directory: String?
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        RowView(row: row.value, gap: gap(above: row.value, after: previous?.value, oxTools),
                oxTools: oxTools, links: links, directory: directory, awaiting: awaiting, expanded: expanded,
                setExpanded: setExpanded)
            .equatable()
    }
}

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat
    // oxTools is a value, so == sees the catalog arrive and a tool row
    // re-renders with its label.
    let oxTools: OxTools
    // links and directory are values, so == sees the session's checkouts
    // change and a tool row re-renders its path.
    let links: FileLinks?
    let directory: String?
    // awaiting holds the tool calls whose approvals wait on the user. It is a
    // value, so == sees an approval arrive or end and a tool row re-renders.
    let awaiting: Set<String>
    // expanded is whether a reasoning, shell call, or message row is open, and
    // setExpanded opens or closes it. Other rows ignore both. expanded is a
    // value, so == sees a toggle and the row re-renders.
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    nonisolated static func == (a: RowView, b: RowView) -> Bool {
        a.row == b.row && a.gap == b.gap && a.oxTools == b.oxTools && a.links == b.links
            && a.directory == b.directory && a.awaiting == b.awaiting && a.expanded == b.expanded
    }

    var body: some View {
        content.padding(.top, gap)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(row.kind.accessibilityIdentifier(oxTools))
    }

    @ViewBuilder private var content: some View {
        switch row.kind {
        case .input(let chunk):
            MarkdownView(blocks: chunk).promptBubble()
        case .received(let sender, let text):
            ReceivedMessageView(sender: sender, text: text, expanded: expanded, setExpanded: setExpanded)
        case .inputImages(let ids, _):
            StoredImagesView(ids: ids)
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .reply(let chunk):
            MarkdownView(blocks: chunk)
        case .replyTail(let text):
            if !row.isBlank {
                MarkdownView(blocks: parseMarkdown(text))
            }
        case .reasoning(let text):
            // Reasoning of one line shows it whole, with nothing to open.
            let reasoning = Excerpt(text)
            let opens = !reasoning.rest.isEmpty
            let line = HStack(alignment: .firstTextBaseline, spacing: 6) {
                RowIcon(symbol: "brain")
                LinkedText(reasoning.first)
                    .lineLimit(opens && !expanded ? 1 : nil)
                    .truncationMode(.tail)
                if opens { Chevron(open: expanded) }
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: 6) {
                if opens {
                    Button {
                        withAnimation(.disclosure(opening: !expanded)) { setExpanded(!expanded) }
                    } label: {
                        line.contentShape(Rectangle())
                    }
                    .buttonStyle(.disclosure)
                    .accessibilityLabel("Reasoning")
                    .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                } else {
                    line.accessibilityElement(children: .combine)
                }
                if expanded && opens {
                    HStack(alignment: .top, spacing: 6) {
                        RowIcon(symbol: "brain").hidden()
                        MarkdownView(blocks: parseMarkdown(reasoning.rest))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            // The content shape keeps the selectable text's
                            // hit region out of the disclosure header.
                            .contentShape(Rectangle())
                    }
                }
            }
            .foregroundStyle(.secondary)
        case .tool(let tool):
            if let message = tool.sentMessage(oxTools) {
                SentMessageView(
                    tool: tool, message: message, oxTools: oxTools, awaiting: awaiting, expanded: expanded,
                    setExpanded: setExpanded)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ToolView(
                        label: tool.label(oxTools), symbol: tool.symbol(oxTools), summary: shown(tool.summary(oxTools)),
                        status: tool.status(awaiting: awaiting), shell: tool.shell,
                        expanded: expanded, setExpanded: setExpanded)
                    if !tool.images.isEmpty {
                        HStack(alignment: .top, spacing: 6) {
                            RowIcon(symbol: tool.symbol(oxTools)).hidden()
                            StoredImagesView(ids: tool.images)
                        }
                    }
                }
            }
        case .shellCompletion(let completion):
            ShellCompletionView(completion: completion, expanded: expanded, setExpanded: setExpanded)
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
        }
    }

    // shown is a tool row's summary as it shows: a path's label relative to
    // the session's directory, which a file tool's row links to the file
    // viewer at the raw path when the session's links open it.
    private func shown(_ summary: ToolSummary) -> ShownSummary {
        switch summary {
        case .text(let text): .text(text)
        case .path(let path, let opens):
            .path(
                String(relativePath(ToolSummary.label(path), in: directory).prefix(120)),
                file: opens ? links?.target(path) : nil)
        }
    }
}

// ShownSummary is what a tool row shows after its label: text, or a path,
// with the file it opens.
enum ShownSummary: Equatable {
    case text(String)
    case path(String, file: String?)
}

// ToolView is a tool call's row, its tool's symbol in its status's color
// followed by its name and input summary. A path keeps its file name when it
// truncates, and links to the file it opens. A shell call's row ends in a
// chevron and opens on a click to its command and output.
struct ToolView: View {
    let label: String
    let symbol: String
    // The process list uses the full description as the label, without a summary.
    let summary: ShownSummary?
    let status: Tool.Status
    let shell: Tool.Shell?
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        if let shell {
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    withAnimation(.disclosure(opening: !expanded)) { setExpanded(!expanded) }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            line
                            Chevron(open: expanded).foregroundStyle(.secondary)
                            if summary != nil { Spacer(minLength: 0) }
                        }
                        if let detail = shell.result?.detail {
                            HStack(spacing: 6) {
                                RowIcon(symbol: symbol).hidden()
                                Text(detail).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.disclosure)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    HStack(alignment: .top, spacing: 6) {
                        RowIcon(symbol: symbol).hidden()
                        ShellView(shell: shell)
                    }
                }
            }
            .font(.tool)
        } else {
            line
        }
    }

    private var line: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            ToolStatusIcon(symbol: symbol, status: status)
            Text(label).fontWeight(.medium)
            switch summary {
            case nil:
                Spacer(minLength: 0)
            case .text(let text):
                summaryText(text).foregroundStyle(.secondary).truncationMode(.tail)
            case .path(let path, let file?):
                // The link stays its own element, named by its path.
                Link(destination: FileLinks.url(file)) { summaryText(path).truncationMode(.head) }
            case .path(let path, nil):
                summaryText(path).foregroundStyle(.secondary).truncationMode(.head)
            }
        }
        .font(.tool)
        .accessibilityElement(children: opensFile ? .contain : .combine)
    }

    private func summaryText(_ text: String) -> some View {
        Text(text).font(.toolSummary).lineLimit(1)
    }

    private var opensFile: Bool {
        if case .path(_, _?) = summary { true } else { false }
    }
}

private struct ShellCompletionView: View {
    let completion: ShellCompletion
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        ToolView(label: "Shell completed", symbol: "terminal", summary: .text(completion.summary),
                 status: completion.status, shell: completion.shell, expanded: expanded, setExpanded: setExpanded)
    }
}

private extension Tool.Status {
    // spoken is the status VoiceOver reads for the row's icon.
    var spoken: String {
        switch self {
        case .running: "Running"
        case .waiting: "Waiting for approval"
        case .done: "Done"
        case .failed: "Failed"
        case .stopped: "Stopped"
        }
    }
}

// ShellView is a shell call's command and, once it returns, its output,
// whose lines scroll sideways rather than wrap.
private struct ShellView: View {
    let shell: Tool.Shell

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(shell.command)
                .padding(10)
            if let output = shell.result?.output, !output.isEmpty {
                Divider()
                ScrollView(.horizontal) {
                    Text(output)
                        .fixedSize()
                        .foregroundStyle(.secondary)
                        .padding(10)
                }
            }
        }
        .font(.smallCode)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    }
}

// QueuedInput is a queued input and its place in the queue. Its ID is its
// message ID where it has one, so its view stays its own as the inputs ahead
// of it are taken.
private struct QueuedInput: Identifiable {
    enum ID: Hashable {
        case message(String)
        case place(Int)
    }

    let place: Int
    let input: Input

    var id: ID { input.messageID.map(ID.message) ?? .place(place) }

    static func list(_ queued: [Input]) -> [QueuedInput] {
        queued.enumerated().map { QueuedInput(place: $0.offset, input: $0.element) }
    }
}

// QueuedView is an input the harness has not taken yet, dimmed, drawn as
// the rows it becomes: a message row for each message or report, or the
// prompt's bubble with its stored images or, for the prompt on its way, its
// attachments. gap is the space above it, none at the top of the transcript.
struct QueuedView: View {
    let input: Input
    var attachments: [Attachment] = []
    let gap: CGFloat
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let completion = input.shellCompletion {
                ShellCompletionView(completion: completion, expanded: expanded, setExpanded: { expanded = $0 })
            } else if let reports = input.reports {
                ForEach(Array(reports.enumerated()), id: \.offset) { _, report in
                    QueuedMessageView(sender: report.sender, text: report.text)
                }
            } else if let sender = input.sender {
                QueuedMessageView(sender: sender, text: input.text)
            } else {
                prompt
            }
            if input.sender != nil || input.reports != nil, !input.images.isEmpty {
                StoredImagesView(ids: input.images).frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .opacity(0.5)
        .padding(.top, gap)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("row-pending")
    }

    private var prompt: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !input.text.allSatisfy(\.isWhitespace) { MarkdownView(blocks: parseMarkdown(input.text)) }
            if !input.images.isEmpty { StoredImagesView(ids: input.images) }
            if !attachments.isEmpty {
                HStack(spacing: 8) {
                    ForEach(Array(attachments.enumerated()), id: \.element.id) { index, attachment in
                        Thumbnail(attachment: attachment).equatable()
                            .accessibilityLabel("Image \(index + 1) of \(attachments.count)")
                    }
                }
            }
        }
        .promptBubble()
    }
}

// QueuedMessageView is a queued message's row, which opens as a received
// one does.
private struct QueuedMessageView: View {
    let sender: Sender
    let text: String
    @State private var expanded = false

    var body: some View {
        ReceivedMessageView(sender: sender, text: text, expanded: expanded, setExpanded: { expanded = $0 })
    }
}

// ReceivedMessageView is a message or report from another session, headed
// with its sender's name. Its relative links start at the sender's
// directory, and stay unlinked when the sender is not listed. It reads the
// store, so a listing change renames it and moves its links past its row's
// equality.
struct ReceivedMessageView: View {
    @Environment(Store.self) private var store
    @Environment(\.fileLinks) private var links
    let sender: Sender
    let text: String
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        MessageView(
            icon: RowIcon(symbol: "envelope").foregroundStyle(.secondary), header: "From: \(store.name(of: sender))",
            text: text, expanded: expanded, setExpanded: setExpanded
        )
        .environment(\.fileLinks, links?.authored(by: store.directory(of: sender)))
    }
}

// ToolStatusIcon is a spinner while a tool call runs, an error symbol once it
// fails, and otherwise its symbol in its status's color.
struct ToolStatusIcon: View {
    let symbol: String
    let status: Tool.Status

    var body: some View {
        Group {
            switch status {
            case .running: RowIcon(symbol: symbol).hidden().overlay { ProgressView().controlSize(spinnerSize) }
            case .waiting: RowIcon(symbol: symbol).foregroundStyle(.orange)
            case .done: RowIcon(symbol: symbol).foregroundStyle(.secondary)
            case .failed: RowIcon(symbol: "exclamationmark.triangle.fill").foregroundStyle(.red)
            case .stopped: RowIcon(symbol: symbol).foregroundStyle(.tertiary)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status.spoken)
    }

#if os(macOS)
    private let spinnerSize = ControlSize.small
#else
    private let spinnerSize = ControlSize.regular
#endif
}

// RowIcon is the symbol that leads a tool or reasoning row. Every symbol
// takes the box of the widest, so the names beside them line up.
struct RowIcon: View {
    let symbol: String

    var body: some View {
        Image(systemName: "terminal").hidden().overlay { Image(systemName: symbol) }
    }
}

// SentMessageView is a message the session sent another session, its
// symbol in the call's status's color.
struct SentMessageView: View {
    @Environment(Store.self) private var store
    let tool: Tool
    let message: Tool.Message
    let oxTools: OxTools
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        MessageView(
            icon: ToolStatusIcon(symbol: tool.symbol(oxTools), status: tool.status(awaiting: awaiting)),
            header: "To: \(store.name(of: message.recipient))", text: message.text,
            expanded: expanded, setExpanded: setExpanded)
    }
}

// MessageView is a message between sessions, laid out as a tool row: its
// icon and header, then its text's first line below the header. A message of
// more than one line has a chevron after its header and opens on a click to
// its whole text.
struct MessageView<Icon: View>: View {
    let icon: Icon
    let header: String
    let text: String
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        let excerpt = Excerpt(text)
        let opens = !excerpt.rest.isEmpty
        let summary = VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                icon
                Text(header).fontWeight(.medium)
                if opens { Chevron(open: expanded).foregroundStyle(.secondary) }
            }
            if !expanded {
                indented(
                    LinkedText(excerpt.first).lineLimit(opens ? 1 : nil).truncationMode(.tail)
                        .foregroundStyle(.secondary))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        VStack(alignment: .leading, spacing: 4) {
            if opens {
                Button {
                    withAnimation(.disclosure(opening: !expanded)) { setExpanded(!expanded) }
                } label: {
                    summary.contentShape(Rectangle())
                }
                .buttonStyle(.disclosure)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            } else {
                summary
            }
            if expanded && opens {
                indented(
                    MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
                        // The content shape keeps the selectable text's hit
                        // region out of the disclosure header.
                        .contentShape(Rectangle()))
            }
        }
    }

    // indented sets content in line with the header, past the icon.
    private func indented(_ content: some View) -> some View {
        HStack(alignment: .top, spacing: 6) {
            RowIcon(symbol: "envelope").hidden()
            content.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// DisclosureStyle is the style of a row's header that opens and closes the
// row: its label as drawn, with no change while pressed.
struct DisclosureStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

extension ButtonStyle where Self == DisclosureStyle {
    static var disclosure: DisclosureStyle { DisclosureStyle() }
}

extension View {
    // promptBubble draws the user's prompt as a filled bubble at the trailing
    // edge.
    func promptBubble() -> some View { modifier(PromptBubble()) }
}

private struct PromptBubble: ViewModifier {
#if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var fraction: CGFloat { sizeClass == .compact ? 1 : 0.75 }
#else
    private let fraction: CGFloat = 0.75
#endif

    func body(content: Content) -> some View {
        BubbleLayout(fraction: fraction) {
            content
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(.fill.secondary, in: RoundedRectangle(cornerRadius: 18))
        }
    }
}

// BubbleLayout fills the width it is offered and places its one subview at
// the trailing edge, no wider than fraction of that width.
struct BubbleLayout: Layout {
    let fraction: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let subview = subviews[0]
        let width = proposal.width ?? subview.sizeThatFits(.unspecified).width / fraction
        let size = subview.sizeThatFits(ProposedViewSize(width: width * fraction, height: nil))
        return CGSize(width: width, height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let subview = subviews[0]
        let offer = ProposedViewSize(width: bounds.width * fraction, height: nil)
        let size = subview.sizeThatFits(offer)
        subview.place(at: CGPoint(x: bounds.maxX - size.width, y: bounds.minY), proposal: offer)
    }
}
