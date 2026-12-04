import OxKit
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label,
// with the composer beneath it, or for an archived session an Unarchive button.
// Images dropped on it attach to the composer's prompt, and a stored image
// the user opens shows in a sheet. With nothing selected, it shows the
// new-session draft if there is one. The Files button shows the
// session's file tree: on the Mac in the inspector, with the file opened from
// it in place of the transcript, and on iPhone pushed over the session, with
// the file opened from it pushed over the tree.
struct DetailView: View {
    let store: Store
#if os(macOS)
    @State private var showingFiles = false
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
                            .accessibilityIdentifier("file-back")
                            .keyboardShortcut("[", modifiers: .command)
                        }
                    }
            } else {
                sessionView
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Toggle(isOn: $showingFiles) {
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
        .inspector(isPresented: $showingFiles) {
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
                case .tree: FileTreeView(store: store)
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
        let session = session
        let dropAttachment: (@MainActor () -> AttachmentCompletion)? = if let session, composing, !session.archived,
            store.canAttach(session.id) {
            { store.beginAttachment(session.id) }
        } else { nil }
        return VStack(spacing: 0) {
            content
                .safeAreaBar(edge: .bottom) {
                    if let session, composing {
                        if session.archived {
                            Button("Unarchive") { store.unarchive(session.id) }
                                .accessibilityIdentifier("unarchive")
                                .disabled(!store.canUnarchive(session.id))
                                .frame(maxWidth: .infinity)
                                .padding(12)
                                .background(.bar)
                        } else {
                            ComposerView(store: store, session: session.id) {
                                SettingsMenus(store: store, session: session.id, harness: session.harness)
                            }
                            // Each session gets its own editor, which takes focus
                            // as soon as the session is selected.
                            .id(session.id)
                        }
                    }
                }
            if let session, composing {
                StatusLine { UsageLine(windows: store.usage(session.id)) }
            }
        }
        .droppingImages(beginAttachment: dropAttachment)
        .sheet(isPresented: Binding(get: { store.shownImage != nil }, set: { if !$0 { store.dismissImage() } })) {
            ImageSheet(store: store)
        }
        .sessionTitle(session?.label ?? "Ox")
    }

    private var session: Session? {
        store.selection.flatMap { store.listing?.sessions[$0] }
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

    private var pending: Outgoing? { session.flatMap { store.chat($0.id).outgoing } }

    private var awaiting: Set<String> { session.map { store.awaiting($0.id) } ?? [] }

    @ViewBuilder private var content: some View {
        if store.listing == nil {
            if case .down(let error?) = store.link {
                ContentUnavailableView(
                    "Can’t Connect to oxd", systemImage: "bolt.horizontal.circle", description: Text(error))
            } else {
                ProgressView()
            }
        } else if let shown = store.transcript.shown {
            // One view shows the session across a reload, so its scroll
            // position and opened rows stay.
            TranscriptView(
                transcript: shown.transcript, pending: pending, awaiting: awaiting,
                acting: store.chat(shown.id).acting)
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

// DraftView is the new-session draft: an empty transcript that shows the prompt
// being created, titled New Session, and the composer with the new session's
// settings, under rows that choose its workspace and worktree. Images dropped
// on it attach to the draft's prompt.
private struct DraftView: View {
    let store: Store
    let draft: NewSession
    let catalog: Catalog

    var body: some View {
        VStack(spacing: 0) {
            TranscriptView(
                transcript: Transcript(), pending: store.chat(NewSession.chatKey).outgoing, awaiting: [],
                acting: store.chat(NewSession.chatKey).acting)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    DraftRows(store: store, draft: draft)
                }
                .safeAreaBar(edge: .bottom) {
                    ComposerView(store: store, session: NewSession.chatKey) {
                        NewSessionMenus(store: store, draft: draft, catalog: catalog)
                    }
                    // A new identity gives the editor focus each time the
                    // draft appears.
                    .id(NewSession.chatKey)
                }
            StatusLine {}
        }
        .droppingImages { store.beginAttachment(NewSession.chatKey) }
        .sessionTitle("New Session")
    }
}

// DraftRows are the draft's choices above the composer, as Codex shows
// them: the workspace, and in a repository whether the session works in a new
// worktree or locally. Each is a row that opens a menu of its choices.
private struct DraftRows: View {
    let store: Store
    let draft: NewSession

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
        .disabled(store.creatingNewSession)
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

// TranscriptView lays out a transcript's rows lazily, starting at its bottom.
// At its bottom it follows new output. Opening a disclosure or scrolling up
// holds it still, and it offers a button back to the bottom. Sending a prompt
// or answering an approval returns it to the bottom.
struct TranscriptView: View {
    let transcript: Transcript
    // pending is the prompt sent and not yet taken, unless the transcript's
    // queue already shows it.
    let pending: Outgoing?
    // awaiting holds the tool calls whose approvals wait on the user.
    let awaiting: Set<String>
    // acting holds the IDs of the user's prompt on the way and answers on
    // the way. A new ID means the user acted.
    let acting: Set<String>
    // The view keeps to its bottom by scrolling to the bottom marker, a view
    // after the last row, which the lazy stack lays out and places exactly.
    private static let bottom = "bottom"
    @State private var position = ScrollPosition(idType: String.self)
    @State private var follow = Follow()
    // expanded holds the ids of the reasoning rows and shell call rows the
    // user opened. The lazy stack recycles row views, so the views cannot
    // keep it.
    @State private var expanded: Set<Int> = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(transcript.rows.enumerated()), id: \.element.id) { i, row in
                    RowView(
                        row: row, gap: gap(above: row, after: i > 0 ? transcript.rows[i - 1] : nil),
                        awaiting: awaiting, expanded: expanded.contains(row.id),
                        setExpanded: { setExpanded(row.id, $0) }
                    ).equatable()
                }
                ForEach(QueuedInput.list(transcript.queued)) { queued in
                    QueuedView(input: queued.input, gap: transcript.rows.isEmpty && queued.place == 0 ? 0 : 20)
                }
                if let pending, !transcript.queued.contains(where: { $0.messageID == pending.id }) {
                    QueuedView(
                        input: Input(messageID: pending.id, text: pending.text), attachments: pending.images,
                        gap: transcript.rows.isEmpty && transcript.queued.isEmpty ? 0 : 20)
                }
                // The marker is the stack's bottom margin, so the view
                // scrolled to it is at the content's end.
                Color.clear.frame(height: 20).id(Self.bottom)
            }
            .textSelection(.enabled)
            .padding([.horizontal, .top], 20)
            .frame(maxWidth: 800, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
#if os(iOS)
        .scrollDismissesKeyboard(.interactively)
#endif
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .onScrollGeometryChange(for: Follow.Extent.self, of: extent) { old, new in
            let scroll = follow.changed(from: old, to: new)
            if scroll {
                position.scrollTo(id: Self.bottom, anchor: .bottom)
            }
        }
        .onChange(of: acting) { old, new in
            if !new.isSubset(of: old) {
                follow.returned()
                position.scrollTo(id: Self.bottom, anchor: .bottom)
            }
        }
        .onScrollPhaseChange { _, phase, context in
            let scroll = follow.userScrolled(phase.byUser, at: extent(context.geometry))
            if scroll {
                position.scrollTo(id: Self.bottom, anchor: .bottom)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if follow.state == .away {
                Button {
                    position.scrollTo(id: Self.bottom, anchor: .bottom)
                } label: {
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

    private func extent(_ geometry: ScrollGeometry) -> Follow.Extent {
        Follow.Extent(
            visibleMaxY: Double(geometry.visibleRect.maxY), visibleHeight: Double(geometry.visibleRect.height),
            height: Double(geometry.contentSize.height), topInset: Double(geometry.contentInsets.top),
            bottomInset: Double(geometry.contentInsets.bottom))
    }

    // setExpanded opens or closes a reasoning row or shell call row. Opening
    // one holds the view still, so its content opens below its header.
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
    var accessibilityIdentifier: String {
        switch self {
        case .input: "row-input"
        case .inputImages: "row-input-images"
        case .reply, .replyTail: "row-reply"
        case .reasoning: "row-reasoning"
        case .tool(let tool): tool.sentMessage == nil ? "row-tool" : "row-sent-message"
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
private func gap(above row: Row, after previous: Row?) -> CGFloat {
    guard let previous, !row.isBlank else { return 0 }
    switch (previous.kind, row.kind) {
    case (.input, .input(_, _, false)), (.input, .inputImages(_, false)): return 8
    case (.reply, .reply), (.reply, .replyTail): return 10
    case (.tool(let a), .tool(let b)) where a.sentMessage == nil && b.sentMessage == nil: return 6
    default: return 20
    }
}

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat
    // awaiting holds the tool calls whose approvals wait on the user. It is a
    // value, so == sees an approval arrive or end and a tool row re-renders.
    let awaiting: Set<String>
    // expanded is whether a reasoning or shell call row is open, and
    // setExpanded opens or closes it. Other rows ignore both. expanded is a value, so == sees a
    // toggle and the row re-renders.
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    nonisolated static func == (a: RowView, b: RowView) -> Bool {
        a.row == b.row && a.gap == b.gap && a.awaiting == b.awaiting && a.expanded == b.expanded
    }

    var body: some View {
        content.padding(.top, gap)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(row.kind.accessibilityIdentifier)
    }

    @ViewBuilder private var content: some View {
        switch row.kind {
        case .input(let header, let chunk, _):
            VStack(alignment: .leading, spacing: 6) {
                if let header {
                    Text("From \(header)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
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
                }
            }
        case .tool(let tool):
            if let message = tool.sentMessage {
                SentMessageView(tool: tool, message: message, awaiting: awaiting)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ToolView(tool: tool, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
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
// input summary. A shell call's row, given setExpanded, opens on a click to
// its command and output.
struct ToolView: View {
    let tool: Tool
    let awaiting: Set<String>
    var expanded = false
    var setExpanded: ((Bool) -> Void)? = nil

    var body: some View {
        if let shell = tool.shell, let setExpanded {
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
            Text(tool.label).fontWeight(.medium)
            Text(tool.summary)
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
        .font(.callout.monospaced())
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
                    Text("From \(report.fromLabel)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                    MarkdownView(blocks: parseMarkdown(report.text))
                }
            } else {
                if let from = input.fromLabel {
                    Text("From \(from)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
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
                Text("To \(store.listing?.sessions[message.to]?.label ?? message.to)")
                    .font(.callout.weight(.semibold)).foregroundStyle(.secondary)
            }
            MarkdownView(blocks: parseMarkdown(message.text))
        }
        .messageBubble(edge: .leading, fromSession: true)
    }
}

extension View {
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
        guard let subview = subviews.first else { return .zero }
        let width = proposal.width ?? subview.sizeThatFits(.unspecified).width / fraction
        let size = subview.sizeThatFits(ProposedViewSize(width: width * fraction, height: nil))
        return CGSize(width: width, height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
        let offer = ProposedViewSize(width: bounds.width * fraction, height: nil)
        let size = subview.sizeThatFits(offer)
        let x = edge == .leading ? bounds.minX : bounds.maxX - size.width
        subview.place(at: CGPoint(x: x, y: bounds.minY), proposal: offer)
    }
}
