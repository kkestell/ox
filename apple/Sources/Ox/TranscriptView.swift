import OxKit
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label
// and, on the Mac, its directory, with the composer beneath it, or for an archived session an
// Unarchive button. Images dropped on it attach to the composer's prompt, and
// a stored image the user opens shows in a sheet. With nothing selected, it
// shows the new-session draft if there is one.
struct DetailView: View {
    let store: Store

    var body: some View {
        Group {
            if let draft = store.shownNewSession, let catalog = store.catalog {
                DraftView(store: store, draft: draft, catalog: catalog)
            } else {
                sessionView
            }
        }
#if os(iOS)
        .safeAreaInset(edge: .top, spacing: 0) {
            ReconnectingLabel(store: store)
        }
#endif
    }

    private var sessionView: some View {
        let session = session
        let dropAttachment: (@MainActor () -> AttachmentCompletion)? = if let session, composing, !session.archived {
            { store.beginAttachment(session.id) }
        } else { nil }
        return content
            .safeAreaInset(edge: .bottom) {
                if let session, composing {
                    if session.archived {
                        Button("Unarchive") { store.unarchive(session.id) }
                            .disabled(!store.canUnarchive(session.id))
                            .frame(maxWidth: .infinity)
                            .padding(12)
                            .background(.bar)
                    } else {
                        ComposerView(store: store, session: session.id) {
                            SettingsMenus(store: store, session: session.id)
                        }
                        // Each session gets its own editor, which takes focus
                        // as soon as the session is selected.
                        .id(session.id)
                        .composerBackdrop()
                    }
                }
            }
            .droppingImages(beginAttachment: dropAttachment)
            .sheet(isPresented: Binding(get: { store.shownImage != nil }, set: { if !$0 { store.dismissImage() } })) {
                ImageSheet(store: store)
            }
            .environment(store)
            .sessionTitle(session?.label ?? "Ox", directory: session?.directory)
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
        } else {
            switch store.transcript {
            case .none:
                ContentUnavailableView("No Session Selected", systemImage: "bubble.left.and.bubble.right")
            case .loading(_, _, let previous?):
                TranscriptView(transcript: previous, pending: pending, awaiting: awaiting)
            case .loading:
                // The loading view fills the detail, so the composer under
                // it stays at the bottom.
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(_, let message):
                ContentUnavailableView(
                    "Can’t Load Session", systemImage: "exclamationmark.triangle", description: Text(message))
            case .live(let id, let transcript):
                TranscriptView(transcript: transcript, pending: pending, awaiting: awaiting)
                    .id(id)
            }
        }
    }
}

// DraftView is the new-session draft: an empty transcript that shows the prompt
// being created, titled New Session with, on the Mac, its workspace's path, and the
// composer with the new session's settings, under rows that choose its
// workspace and worktree. Images dropped on it attach to the draft's prompt.
private struct DraftView: View {
    let store: Store
    let draft: NewSession
    let catalog: Catalog

    var body: some View {
        TranscriptView(transcript: Transcript(), pending: store.chat(draft.sessionID).outgoing, awaiting: [])
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 0) {
                    DraftRows(store: store, draft: draft)
                    ComposerView(store: store, session: draft.sessionID) {
                        NewSessionMenus(store: store, draft: draft, catalog: catalog)
                    }
                    // A new identity gives the editor focus each time the
                    // draft appears.
                    .id(draft.sessionID)
                }
                .composerBackdrop()
            }
            .droppingImages { store.beginAttachment(draft.sessionID) }
            .sessionTitle(
                "New Session", directory: store.listing?.workspaces.first { $0.id == draft.form.workspaceID }?.path)
    }
}

// DraftRows are the draft's choices above the composer, as Codex shows
// them: the workspace, and in a repository whether the session works in a new
// worktree or locally. Each is a row that opens a menu of its choices.
private struct DraftRows: View {
    let store: Store
    let draft: NewSession

    var body: some View {
        let form = store.newSession?.form ?? draft.form
        VStack(alignment: .leading, spacing: 4) {
            Menu {
                Picker("Workspace", selection: newSessionBinding(store, draft, \.workspaceID)) {
                    ForEach(store.shownWorkspaces) { workspace in
                        Text((workspace.path as NSString).lastPathComponent).tag(workspace.id)
                    }
                }
                .pickerStyle(.inline)
            } label: {
                row(store.shownWorkspaces.first { $0.id == form.workspaceID }
                    .map { ($0.path as NSString).lastPathComponent } ?? "Workspace", systemImage: "folder")
            }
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
            }
        }
        .settingsMenuStyle()
        .disabled(store.creatingNewSession)
        .padding(.horizontal, 24)
    }

    private func row(_ title: String, systemImage: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: systemImage).frame(width: 24)
            Text(title)
            Image(systemName: "chevron.up.chevron.down").font(.caption)
        }
        .foregroundStyle(.secondary)
        .padding(.vertical, 8)
    }
}

private extension View {
    @ViewBuilder func sessionTitle(_ title: String, directory: String?) -> some View {
#if os(macOS)
        navigationTitle(title).navigationSubtitle(directory ?? "")
#else
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
#endif
    }
}

// TranscriptView lays out a transcript's rows lazily, starting at its bottom.
// At its bottom it follows new output. Opening a disclosure or scrolling up
// holds it still, and it offers a button back to the bottom.
struct TranscriptView: View {
    let transcript: Transcript
    // pending is the prompt sent and not yet taken, unless the transcript's
    // queue already shows it.
    let pending: Outgoing?
    // awaiting holds the tool calls whose approvals wait on the user.
    let awaiting: Set<String>
    // The view keeps to its bottom by scrolling to the bottom marker, a view
    // after the last row, which the lazy stack lays out and places exactly.
    private static let bottom = "bottom"
    @State private var position = ScrollPosition(idType: String.self)
    @State private var follow = Follow()
    // expanded holds the ids of the work groups, reasoning rows, and shell
    // call rows the user opened. The lazy stack recycles row views, so the
    // views cannot keep it.
    @State private var expanded: Set<Int> = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(transcript.rows.enumerated()), id: \.element.id) { i, row in
                    let above = gap(above: row, after: i > 0 ? transcript.rows[i - 1] : nil)
                    if case .work(let work) = row.kind {
                        WorkView(
                            id: row.id, work: work, space: above, awaiting: awaiting, expanded: expanded,
                            setExpanded: setExpanded)
                    } else {
                        RowView(
                            row: row, gap: above, awaiting: awaiting, expanded: expanded.contains(row.id),
                            setExpanded: { setExpanded(row.id, $0) }
                        ).equatable()
                    }
                }
                ForEach(Array(transcript.queued.enumerated()), id: \.offset) { i, input in
                    QueuedView(input: input, gap: transcript.rows.isEmpty && i == 0 ? 0 : 20)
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
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .onScrollGeometryChange(for: Follow.Extent.self, of: extent) { old, new in
            let scroll = follow.changed(from: old, to: new)
            if scroll {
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
                .padding(16)
            }
        }
    }

    private func extent(_ geometry: ScrollGeometry) -> Follow.Extent {
        Follow.Extent(
            visibleMaxY: Double(geometry.visibleRect.maxY), height: Double(geometry.contentSize.height),
            bottomInset: Double(geometry.contentInsets.bottom))
    }

    // setExpanded opens or closes a work group, reasoning row, or shell call
    // row. Opening one holds the view still, so its content opens below its
    // header.
    private func setExpanded(_ id: Int, _ open: Bool) {
        if open {
            expanded.insert(id)
            follow.opened()
        } else {
            expanded.remove(id)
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
// blocks within a chunk, and a run of tool calls and reasoning stays compact.
// Any other change from one item to the next opens a wider gap, so separate
// items read as separate.
private func gap(above row: Row, after previous: Row?) -> CGFloat {
    guard let previous else { return 0 }
    switch (previous.kind, row.kind) {
    case (_, .replyTail(let text)) where text.allSatisfy(\.isWhitespace): return 0
    case (.input, .input(_, _, false)), (.input, .inputImages(_, false)): return 8
    case (.reply, .reply), (.reply, .replyTail): return 10
    case (.tool, .tool), (.tool, .reasoning), (.reasoning, .tool), (.reasoning, .reasoning): return 6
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
    }

    @ViewBuilder private var content: some View {
        switch row.kind {
        case .input(let header, let chunk, _):
            VStack(alignment: .leading, spacing: 6) {
                if let header {
                    Text(header).font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                }
                MarkdownView(blocks: chunk)
            }
            .inputBubble()
        case .inputImages(let ids, _):
            StoredImagesView(ids: ids)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .reply(let chunk):
            MarkdownView(blocks: chunk)
        case .replyTail(let text):
            if !text.allSatisfy(\.isWhitespace) {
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
                if expanded {
                    MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        case .tool(let tool):
            VStack(alignment: .leading, spacing: 6) {
                ToolView(tool: tool, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
                if !tool.images.isEmpty { StoredImagesView(ids: tool.images) }
            }
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
        case .work:
            EmptyView()
        }
    }
}

// WorkView is a work group folded under a header. Collapsed, a running group
// shows its latest item, a paused group shows only its header, and a turn's
// ended group shows its final reply. Expanded, it shows every item and then
// the final reply.
struct WorkView: View {
    let id: Int
    let work: Work
    let space: CGFloat
    let awaiting: Set<String>
    // expanded holds the ids of the open work groups, reasoning rows, and
    // shell call rows, and setExpanded opens or closes one.
    let expanded: Set<Int>
    let setExpanded: (Int, Bool) -> Void

    var body: some View {
        let open = expanded.contains(id)
        VStack(alignment: .leading, spacing: 8) {
            Button {
                setExpanded(id, !open)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    title
                }
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open || !work.final.isEmpty || work.ended == nil {
                Divider()
            }
            if open {
                let rows = work.items + work.final
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    RowView(
                        row: row, gap: gap(above: row, after: i > 0 ? rows[i - 1] : nil), awaiting: awaiting,
                        expanded: expanded.contains(row.id), setExpanded: { setExpanded(row.id, $0) }
                    ).equatable()
                }
            } else if work.ended == nil {
                if let latest = work.items.last(where: { !isBlankTail($0) }) { Latest(row: latest, awaiting: awaiting) }
            } else {
                ForEach(Array(work.final.enumerated()), id: \.element.id) { i, row in
                    RowView(
                        row: row, gap: gap(above: row, after: i > 0 ? work.final[i - 1] : nil), awaiting: awaiting,
                        expanded: expanded.contains(row.id), setExpanded: { setExpanded(row.id, $0) }
                    ).equatable()
                }
            }
        }
        .padding(.top, space)
    }

    @ViewBuilder private var title: some View {
        if let ended = work.ended {
            Text("Worked for \(formatDuration(ended.timeIntervalSince(work.started)))")
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("Working for \(formatDuration(context.date.timeIntervalSince(work.started)))")
            }
        }
    }

    private func isBlankTail(_ row: Row) -> Bool {
        if case .replyTail(let text) = row.kind { text.allSatisfy(\.isWhitespace) } else { false }
    }
}

// Latest is the newest item of a running turn, shown in one compact form.
private struct Latest: View {
    let row: Row
    let awaiting: Set<String>

    var body: some View {
        switch row.kind {
        case .tool(let tool):
            ToolView(tool: tool, awaiting: awaiting)
        case .reasoning:
            Text("Reasoning").foregroundStyle(.secondary)
        case .reply(let chunk):
            MarkdownView(blocks: chunk).lineLimit(3)
        case .replyTail(let text):
            MarkdownView(blocks: parseMarkdown(text)).lineLimit(3)
        default:
            EmptyView()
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
            switch tool.status(awaiting: awaiting) {
            case .running:
                // The spinner takes a hidden symbol's size and baseline, so
                // the name beside it lines up with the other rows'.
                Image(systemName: "checkmark.circle").hidden().overlay { ProgressView().controlSize(.mini) }
            case .waiting:
                Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
            case .done:
                Image(systemName: "checkmark.circle").foregroundStyle(.secondary)
            case .failed:
                Image(systemName: "xmark.circle").foregroundStyle(.red)
            case .stopped:
                Image(systemName: "stop.circle").foregroundStyle(.secondary)
            }
            Text(tool.label).fontWeight(.medium)
            Text(tool.summary)
                .font(.callout.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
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
                    Text(report.fromLabel).font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                    Text(report.text)
                }
            } else {
                if let from = input.fromLabel {
                    Text(from).font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                }
                if !input.text.allSatisfy(\.isWhitespace) { Text(input.text) }
            }
            if !input.images.isEmpty { StoredImagesView(ids: input.images) }
            if !attachments.isEmpty {
                HStack(spacing: 8) {
                    ForEach(attachments) { Thumbnail(attachment: $0).equatable() }
                }
            }
        }
        .inputBubble()
        .opacity(0.5)
        .padding(.top, gap)
    }
}

extension View {
    // inputBubble draws the user's prompt, or a report, as a glass bubble.
    func inputBubble() -> some View {
        padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 18))
    }

    // composerBackdrop fades the transcript out behind the composer and
    // hides it below, to the bottom edge of the window.
    func composerBackdrop() -> some View {
        background {
            Rectangle()
                .fill(.background)
                .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.4)],
                                     startPoint: .top, endPoint: .bottom))
                .ignoresSafeArea(edges: .bottom)
        }
    }
}
