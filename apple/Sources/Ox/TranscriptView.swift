import OxKit
import QuickLook
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label,
// with the composer beneath it. Images dropped on it attach to the composer's
// prompt, and a stored image the user opens shows in Quick Look. With a
// new-session draft selected, it shows the draft. The Files button shows the
// session's file tree: on the Mac in the inspector, with the file opened from
// it in place of the transcript, and on iPhone pushed over the session, with
// the file opened from it pushed over the tree.
struct DetailView: View {
    let store: Store
#if os(macOS)
    // showingFiles is whether the inspector shows the file tree.
    private var showingFiles: Binding<Bool> {
        Binding(get: { store.showingFileTree }, set: { store.setFileTreeShown($0) })
    }
#else
    @State private var route: [FileRoute] = []
#endif

    var body: some View {
#if os(macOS)
        // The inspector hangs off one container, so it keeps its width when
        // a file takes the transcript's place.
        ZStack {
            if let draft = store.shownNewSession, let catalog = store.catalog {
                DraftView(store: store, draft: draft, catalog: catalog)
            } else if let path = store.openFile {
                FileView(store: store, path: path)
                    .toolbar {
                        ToolbarItem(placement: .navigation) {
                            Button(action: store.closeFile) {
                                Label("Back", systemImage: "chevron.left")
                            }
                            .help("Back")
                            .keyboardShortcut("[", modifiers: .command)
                        }
                    }
            } else {
                sessionView
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Toggle(isOn: showingFiles) {
                    Label("Files", systemImage: "folder")
                }
                .help("Files")
                .accessibilityIdentifier("files")
                .disabled(session == nil)
            }
        }
        // The inspector is an inner split beside the transcript, and the
        // detail column's minimum width counts the inspector's width. Its
        // maximum keeps that minimum bounded, so the window's split views
        // settle when the sidebar or inspector opens or closes, the window
        // resizes, or the divider moves.
        .inspector(isPresented: showingFiles) {
            FileTreeView(store: store)
                .inspectorColumnWidth(min: 200, ideal: 260, max: 400)
        }
#else
        NavigationStack(path: $route) {
            Group {
                if let draft = store.shownNewSession, let catalog = store.catalog {
                    DraftView(store: store, draft: draft, catalog: catalog)
                } else {
                    sessionView
                        .toolbar {
                            if session != nil {
                                ToolbarItem(placement: .topBarTrailing) {
                                    NavigationLink(value: FileRoute.tree) {
                                        Label("Files", systemImage: "folder")
                                    }
                                }
                            }
                        }
                }
            }
            .navigationDestination(for: FileRoute.self) { route in
                switch route {
                case .tree:
                    FileTreeView(store: store)
                        .onAppear { store.setFileTreeShown(true) }
                        .onDisappear { store.setFileTreeShown(false) }
                case .file(let path): FileView(store: store, path: path)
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
        SessionHostingView(store: store)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea(.container, edges: .top)
            .sessionTitle(session?.label ?? "Ox")
#else
        SessionContent(store: store).sessionTitle(session?.label ?? "Ox")
#endif
    }

    private var session: Session? {
        store.selectedSession.flatMap { store.listing?.sessions[$0] }
    }
}

#if os(macOS)
// The split view assigns the detail its size. Keep the transcript's
// content-driven layout and transactions out of the window's view graph.
private struct SessionHostingView: NSViewRepresentable {
    let store: Store

    func makeNSView(context: Context) -> NSHostingView<SessionContent> {
        let view = NSHostingView(rootView: SessionContent(store: store))
        view.sizingOptions = []
        return view
    }

    func updateNSView(_ view: NSHostingView<SessionContent>, context: Context) {}
}
#endif

private struct SessionContent: View {
    let store: Store
    var body: some View {
        let session = session
        let dropAttachment: (@MainActor () -> AttachmentCompletion)? = if let session, composing, !session.archived {
            { store.beginAttachment(session.id) }
        } else { nil }
        return VStack(spacing: 0) {
            content
                .safeAreaBar(edge: .bottom) {
                    if let session, composing {
                        ComposerView(store: store, session: session.id) {
                            SettingsMenus(store: store, session: session.id, harness: session.harness)
                        }
                        // Each session gets its own editor, which takes focus
                        // as soon as the session is selected.
                        .id(session.id)
                    }
                }
            if let session, composing {
                StatusLine {
                    if !session.archived { UsageLine(windows: store.usage(session.id)) }
                }
            }
        }
        .droppingImages(beginAttachment: dropAttachment)
        .quickLookPreview(Binding(get: { store.shownImage }, set: { if $0 == nil { store.dismissImage() } }))
        .environment(store)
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
                transcript: shown.transcript,
                pending: store.chat(shown.id).pendingPrompt(queued: shown.transcript.queued), awaiting: awaiting,
                acting: store.chat(shown.id).acting, oxTools: store.oxTools)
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
// settings, under rows that choose its workspace and worktree. Images dropped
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
                pending: store.chat(draft.id).pendingPrompt(queued: []), awaiting: [],
                acting: store.chat(draft.id).acting, oxTools: store.oxTools)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    DraftRows(store: store, draft: draft)
                }
                .safeAreaBar(edge: .bottom) {
                    ComposerView(store: store, session: draft.id) {
                        NewSessionMenus(store: store, draft: draft, catalog: catalog)
                    }
                    // Each draft gets its own editor, which takes focus each
                    // time the draft appears.
                    .id(draft.id)
                }
            StatusLine {}
        }
        .droppingImages { store.beginAttachment(draft.id) }
        .sessionTitle("New Session")
    }
}

// DraftRows are the draft's choices above the composer, as Codex shows
// them: the workspace, and in a repository whether the session works in a new
// worktree or locally. Each is a row that opens a menu of its choices.
private struct DraftRows: View {
    let store: Store
    let draft: NewSession
    @Environment(\.addWorkspace) private var addWorkspace

    var body: some View {
        let form = draft.form
        VStack(alignment: .leading, spacing: 12) {
            Menu {
                Picker("Workspace", selection: newSessionBinding(store, draft, \.workspaceID)) {
                    ForEach(store.shownWorkspaces) { workspace in
                        Text(workspace.name).tag(workspace.id)
                    }
                }
                .pickerStyle(.inline)
                Divider()
                Button("Add Workspace…", systemImage: "folder.badge.plus", action: addWorkspace.callAsFunction)
                    .disabled(!store.canAddWorkspace)
            } label: {
                row(store.shownWorkspaces.first { $0.id == form.workspaceID }
                    .map(\.name) ?? "Workspace", systemImage: "folder")
            }
            .accessibilityIdentifier("draft-workspace")
            if draft.offersWorktree {
                Menu {
                    Picker("Worktree", selection: newSessionBinding(store, draft, \.worktree)) {
                        Label("New Worktree", systemImage: "arrow.triangle.branch").tag(true)
                        Label("Work Locally", systemImage: "laptopcomputer").tag(false)
                    }
                    .pickerStyle(.inline)
                } label: {
                    row(form.worktree ? "New Worktree" : "Work Locally",
                        systemImage: form.worktree ? "arrow.triangle.branch" : "laptopcomputer")
                }
                .accessibilityIdentifier("draft-worktree")
            }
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
    // pending is the prompt on its way that oxd's queue does not show.
    let pending: Outgoing?
    // awaiting holds the tool calls whose approvals wait on the user.
    let awaiting: Set<String>
    // acting holds the IDs of the user's prompt on the way and answers on
    // the way. A new ID means the user acted.
    let acting: Set<String>
    // oxTools name Ox's MCP tools, which tool rows show by label.
    let oxTools: OxTools
    @State private var position = ScrollPosition()
    @State private var follow = Follow()
#if os(macOS)
    @State private var window = Window(minimum: 12)
#else
    @State private var window = Window()
#endif
    // expanded holds the ids of the reasoning rows and shell call rows the
    // user opened, which stay open while their rows are outside the window.
    @State private var expanded: Set<Int> = []

    var body: some View {
        let rows = transcript.rows
        let start = window.start(of: rows.count)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(zip(start..., rows[start...])), id: \.1.id) { i, row in
                    ObservedRowView(
                        row: row, previous: i > 0 ? rows[i - 1] : nil,
                        oxTools: oxTools, awaiting: awaiting, expanded: expanded.contains(row.id),
                        setExpanded: { setExpanded(row.id, $0) })
                }
                ForEach(QueuedInput.list(transcript.queued)) { queued in
                    QueuedView(input: queued.input, gap: rows.isEmpty && queued.place == 0 ? 0 : 20)
                }
                if let pending {
                    QueuedView(
                        input: Input(messageID: nil, text: pending.text), attachments: pending.images,
                        gap: rows.isEmpty && transcript.queued.isEmpty ? 0 : 20)
                }
            }
            .textSelection(.enabled)
            .padding(20)
            .frame(maxWidth: 800, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
#if os(iOS)
        .scrollDismissesKeyboard(.interactively)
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

    // setExpanded opens or closes a reasoning row or shell call row. Opening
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

private extension Row.Kind {
    // accessibilityIdentifier names the row's kind for UI tests.
    func accessibilityIdentifier(_ ox: OxTools) -> String {
        switch self {
        case .input: "row-input"
        case .inputImages: "row-input-images"
        case .reply, .replyTail: "row-reply"
        case .reasoning: "row-reasoning"
        case .tool(let tool): tool.sentMessage(ox) == nil ? "row-tool" : "row-sent-message"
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
// blocks within a chunk, and a run of tool calls stays compact; a sent
// message is a bubble, not part of the run. Any other change from one item to
// the next opens a wider gap, so separate items read as separate.
private func gap(above row: Row, after previous: Row?, _ ox: OxTools) -> CGFloat {
    guard let previous, !row.isBlank else { return 0 }
    switch (previous.kind, row.kind) {
    case (.input, .input(_, _, false)), (.input, .inputImages(_, false)): return 8
    case (.reply, .reply), (.reply, .replyTail): return 10
    case (.tool(let a), .tool(let b)) where a.sentMessage(ox) == nil && b.sentMessage(ox) == nil: return 6
    default: return 20
    }
}

// Read the observable row here, not in the transcript's ForEach. A text
// delta does not rebuild the list, composer, or Session menu.
private struct ObservedRowView: View {
    let row: LiveRow
    let previous: LiveRow?
    let oxTools: OxTools
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        RowView(row: row.value, gap: gap(above: row.value, after: previous?.value, oxTools),
                oxTools: oxTools, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
            .equatable()
    }
}

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat
    // oxTools is a value, so == sees the catalog arrive and a tool row
    // re-renders with its label.
    let oxTools: OxTools
    // awaiting holds the tool calls whose approvals wait on the user. It is a
    // value, so == sees an approval arrive or end and a tool row re-renders.
    let awaiting: Set<String>
    // expanded is whether a reasoning or shell call row is open, and
    // setExpanded opens or closes it. Other rows ignore both. expanded is a
    // value, so == sees a toggle and the row re-renders.
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    nonisolated static func == (a: RowView, b: RowView) -> Bool {
        a.row == b.row && a.gap == b.gap && a.oxTools == b.oxTools && a.awaiting == b.awaiting
            && a.expanded == b.expanded
    }

    var body: some View {
        content.padding(.top, gap)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(row.kind.accessibilityIdentifier(oxTools))
    }

    @ViewBuilder private var content: some View {
        switch row.kind {
        case .input(let header, let chunk, _):
            VStack(alignment: .leading, spacing: 6) {
                if let header {
                    Text("From \(header)").messageHeader()
                }
                MarkdownView(blocks: chunk)
            }
            .inputBubble(fromSession: header != nil)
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
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    setExpanded(!expanded)
                } label: {
                    // The chevron takes a hidden status symbol's size and
                    // baseline, so the label lines up with tool rows' names.
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "checkmark.circle").hidden().overlay {
                            Image(systemName: "chevron.right")
                                .font(.caption.weight(.semibold))
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                        Text("Reasoning")
                    }
                    .foregroundStyle(.secondary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // The content shape keeps the selectable text's hit
                        // region out of the disclosure header.
                        .contentShape(Rectangle())
                }
            }
        case .tool(let tool):
            if let message = tool.sentMessage(oxTools) {
                SentMessageView(tool: tool, message: message, awaiting: awaiting)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ToolView(
                        tool: tool, oxTools: oxTools, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
                    if !tool.images.isEmpty { StoredImagesView(ids: tool.images) }
                }
            }
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
        }
    }
}

// ToolView is a tool call's row, its status icon followed by its name and
// input summary. A shell call's row opens on a click to its command and
// output.
struct ToolView: View {
    let tool: Tool
    let oxTools: OxTools
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        if let shell = tool.shell {
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    setExpanded(!expanded)
                } label: {
                    line.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    ShellView(shell: shell)
                }
            }
        } else {
            line
        }
    }

    private var line: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            ToolStatusIcon(status: tool.status(awaiting: awaiting))
            Text(tool.label(oxTools)).fontWeight(.medium)
            Text(tool.summary(oxTools))
                .font(.callout.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .accessibilityElement(children: .combine)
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

// ShellView is a shell call's command and, once it returns, its output.
private struct ShellView: View {
    let shell: Tool.Shell

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(shell.command)
                .padding(10)
            if let output = shell.output, !output.isEmpty {
                Divider()
                Text(output)
                    .foregroundStyle(.secondary)
                    .padding(10)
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

// QueuedView is an input the harness has not taken yet, dimmed, with its
// stored images, or for the prompt on its way, its attachments. gap is the
// space above it, none at the top of the transcript, as for the input row it
// becomes.
struct QueuedView: View {
    let input: Input
    var attachments: [Attachment] = []
    let gap: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let reports = input.reports {
                ForEach(Array(reports.enumerated()), id: \.offset) { _, report in
                    Text("From \(report.fromLabel)").messageHeader()
                    MarkdownView(blocks: parseMarkdown(report.text))
                }
            } else {
                if let from = input.fromLabel {
                    Text("From \(from)").messageHeader()
                }
                if !input.text.allSatisfy(\.isWhitespace) { MarkdownView(blocks: parseMarkdown(input.text)) }
            }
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
        .inputBubble(fromSession: input.reports != nil || input.fromLabel != nil)
        .opacity(0.5)
        .padding(.top, gap)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("row-pending")
    }
}

// ToolStatusIcon is a tool call's status as a dot, outlined once the call was
// stopped.
struct ToolStatusIcon: View {
    let status: Tool.Status

    var body: some View {
        let dot =
            switch status {
            case .running: StatusDot(filled: true, color: .green)
            case .waiting: StatusDot(filled: true, color: .orange)
            case .done: StatusDot(filled: true, color: .gray)
            case .failed: StatusDot(filled: true, color: .red)
            case .stopped: StatusDot(filled: false, color: .gray)
            }
        // The dot takes a hidden symbol's size and baseline, so the name
        // beside it lines up with the reasoning row's.
        Image(systemName: "checkmark.circle").hidden().overlay { dot }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status.spoken)
    }
}

// SentMessageView is a message the session sent another session, drawn as
// the messages it receives are, at the leading edge: the recipient, then the
// text. The call's status shows beside the recipient until it is done.
struct SentMessageView: View {
    @Environment(Store.self) private var store
    let tool: Tool
    let message: Tool.Message
    let awaiting: Set<String>

    var body: some View {
        let status = tool.status(awaiting: awaiting)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if status != .done { ToolStatusIcon(status: status) }
                Text("To \(store.listing?.sessions[message.to]?.label ?? message.to)").messageHeader()
            }
            MarkdownView(blocks: parseMarkdown(message.text))
        }
        .messageBubble(edge: .leading, fromSession: true)
    }
}

extension View {
    // messageHeader sets the line that names a message's sender or recipient.
    func messageHeader() -> some View { font(.callout.weight(.semibold)).foregroundStyle(.secondary) }

    // inputBubble draws the session's input as a filled bubble at the
    // trailing edge: the user's prompt, or a message or report from a session.
    func inputBubble(fromSession: Bool) -> some View {
        messageBubble(edge: .trailing, fromSession: fromSession)
    }

    // messageBubble draws a message as a filled bubble at edge, tinted when
    // it passes between sessions rather than coming from the user.
    func messageBubble(edge: HorizontalEdge, fromSession: Bool) -> some View {
        modifier(MessageBubble(edge: edge, fromSession: fromSession))
    }
}

private struct MessageBubble: ViewModifier {
    let edge: HorizontalEdge
    let fromSession: Bool

#if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var fraction: CGFloat { sizeClass == .compact ? 1 : 0.75 }
#else
    private let fraction: CGFloat = 0.75
#endif

    func body(content: Content) -> some View {
        BubbleLayout(fraction: fraction, edge: edge) {
            content
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(
                    fromSession ? AnyShapeStyle(Color.accentColor.opacity(0.15)) : AnyShapeStyle(.fill.secondary),
                    in: RoundedRectangle(cornerRadius: 18))
        }
    }
}

// BubbleLayout fills the width it is offered and places its one subview at
// edge, no wider than fraction of that width.
struct BubbleLayout: Layout {
    let fraction: CGFloat
    let edge: HorizontalEdge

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
        let x = edge == .leading ? bounds.minX : bounds.maxX - size.width
        subview.place(at: CGPoint(x: x, y: bounds.minY), proposal: offer)
    }
}
