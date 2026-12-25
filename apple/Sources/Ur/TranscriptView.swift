import UrKit
import QuickLook
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label,
// with the composer beneath it. Images dropped on it attach to the composer's
// prompt, and a stored image the user opens shows in Quick Look. With a
// new-session draft selected, it shows the draft. A button shows each of the
// session's panels: on the Mac in the inspector, one at a time, and on iPhone
// pushed over the session.
struct DetailView: View {
    private enum Panel { case changes, processes }

    let store: Store
    @State private var panel: Panel?

    var body: some View {
#if os(macOS)
        content
            .sessionTitle(store.shownNewSession != nil ? "New Session" : session?.label ?? "Ur")
            .navigationSubtitle(subtitle)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Toggle(isOn: shows(.changes)) { changesLabel }
                        .help("Changes")
                        .accessibilityIdentifier("changes")
                        .disabled(session == nil)
                }
                ToolbarItem(placement: .primaryAction) {
                    ProcessCount(starts: session?.processStarts ?? []) { count in
                        Toggle(isOn: shows(.processes)) {
                            ProcessesButtonLabel(count: count)
                        }
                    }
                    .help("Processes")
                    .accessibilityIdentifier("processes")
                    .disabled(session == nil)
                }
            }
            // The inspector is an inner split beside the transcript, and the
            // detail column's minimum width counts the inspector's width. Its
            // maximum keeps that minimum bounded, so the window's split views
            // settle when the sidebar or inspector opens or closes, the window
            // resizes, or the divider moves. Each panel has an inspector of its
            // own, which keeps the width the user gives it.
            .inspector(isPresented: shows(.changes)) {
                ChangesView(store: store)
                    .inspectorColumnWidth(min: 280, ideal: 480, max: 1000)
            }
            .inspector(isPresented: shows(.processes)) {
                ProcessesView(store: store)
                    .inspectorColumnWidth(min: 200, ideal: 260, max: 400)
            }
#else
        NavigationStack {
            content
                .toolbar {
                    if session != nil {
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            Button { panel = .changes } label: { changesLabel }
                            ProcessCount(starts: session?.processStarts ?? []) { count in
                                Button { panel = .processes } label: { ProcessesButtonLabel(count: count) }
                            }
                        }
                    }
                }
                .navigationDestination(item: $panel) { panel in
                    switch panel {
                    case .changes:
                        ChangesView(store: store)
                            .navigationTitle("Changes")
                            .navigationBarTitleDisplayMode(.inline)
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
        .onChange(of: store.selection) { panel = nil }
#endif
    }

    @ViewBuilder private var content: some View {
        if let draft = store.shownNewSession, store.canNewSession {
            DraftView(store: store, draft: draft)
        } else {
#if os(macOS)
            SessionHostingView(store: store)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .ignoresSafeArea(.container, edges: .top)
#else
            SessionContent(store: store)
                .sessionTitle(session?.label ?? "Ur")
                .navigationSubtitle(subtitle)
#endif
        }
    }

    private var changesLabel: some View {
        Label("Changes", systemImage: "plus.forwardslash.minus")
    }

#if os(macOS)
    // shows is whether each shows beside the session, in place of the other.
    private func shows(_ each: Panel) -> Binding<Bool> {
        Binding(
            get: { panel == each && session != nil },
            set: { shown in
                // One that closes as the other opens leaves the other be.
                if shown { panel = each } else if panel == each { panel = nil }
            })
    }
#endif

    private var session: Session? {
        store.selectedSession.flatMap { store.listing?.sessions[$0] }
    }

    private var subtitle: String {
        guard let session, let listing = store.listing,
            let workspace = listing.workspace(listing.workspace(of: session))
        else { return "" }
        return "\(workspace.displayName) · \(URL(filePath: session.directory).lastPathComponent)"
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

// SessionContent is the selected session's transcript and composer.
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
                        UsageStatus(limits: store.limits(session.id))
                    }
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
            NoListing(store: store, title: "Can’t Connect to urd")
        } else if let shown = store.transcript.shown {
            // One view shows the session across a reload, so its scroll
            // position and opened rows stay.
            TranscriptView(
                transcript: shown.transcript, awaiting: awaiting, acting: store.chat(shown.id).acting,
                directory: store.listing?.sessions[shown.id]?.directory ?? "",
                working: store.showsWorking(shown.id), readEarlier: store.readEarlier)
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
    @State private var transcript = LiveTranscript()

    var body: some View {
        VStack(spacing: 0) {
            TranscriptView(
                transcript: transcript,
                pending: store.chat(draft.id).pendingPrompt, awaiting: [], acting: store.chat(draft.id).acting)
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
                NewSessionMenus(store: store, draft: draft)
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
        let workspaces = byName(store.listing?.workspaces ?? [])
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
    // pending is a new-session draft's prompt on its way, before urd has
    // the session.
    var pending: Outgoing? = nil
    // awaiting holds the tool calls whose approvals wait on the user.
    let awaiting: Set<String>
    // acting holds the IDs of the user's prompt on the way and answers on
    // the way. A new ID means the user acted.
    let acting: Set<String>
    // directory is the session's directory, which tool rows show paths
    // relative to.
    var directory = ""
    // working is whether the transcript says that the session works.
    var working = false
    // readEarlier asks for the rows before the transcript's first, while it
    // has any.
    var readEarlier: () -> Void = {}
    @State private var position = ScrollPosition()
    @State private var follow = Follow()
#if os(macOS)
    @State private var window = Window(minimum: 12)
#else
    @State private var window = Window()
#endif
    // expanded holds the ids of the reasoning, shell call, and message rows
    // the user opened, which stay open while their rows are outside the window.
    @State private var expanded: Set<Row.ID> = []

    var body: some View {
        let rows = transcript.rows
        let start = window.start(of: rows.count)
        // steers are the messages the agent takes as soon as it can. The
        // composer lists the prompts queued for after the turn.
        let steers = transcript.waiting.filter { !$0.queued }
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if start == 0 && transcript.hasEarlier {
                    ProgressView()
                        .controlSize(.small)
                        .frame(maxWidth: .infinity)
                        .padding(.bottom, 20)
                        .accessibilityLabel("Loading earlier messages")
                }
                ForEach(Array(zip(start..., rows[start...])), id: \.1.id) { i, row in
                    ObservedRowView(
                        row: row, previous: i > 0 ? rows[i - 1] : nil,
                        directory: directory, awaiting: awaiting,
                        expanded: expanded.contains(row.id), setExpanded: { setExpanded(row.id, $0) })
                }
                if !steers.isEmpty || pending != nil {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(steers.enumerated()), id: \.element.id) { place, prompt in
                            QueuedView(message: prompt.message, gap: rows.isEmpty && place == 0 ? 0 : 20)
                        }
                        if let pending {
                            QueuedPrompt(prompt: pending, gap: rows.isEmpty && steers.isEmpty ? 0 : 20)
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Queued input")
                }
                if working {
                    WorkingRow().padding(.top, 20)
                }
            }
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
        .onChange(of: transcript.prepended) { old, new in window.prepended(new - old) }
        .onScrollGeometryChange(for: Follow.Place.self, of: place) { old, new in
            if follow.holdsBottom {
                let viewport = new.height - new.gap - new.top
                var fitted = window
                fitted.fit(height: new.height, viewport: viewport, of: rows.count)
                if fitted != window { window = fitted }
                // Leave room to scroll, as the window does.
                if window.start(of: rows.count) == 0, new.height < 1.5 * viewport { readEarlier() }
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
                    let place = place(context.geometry)
                    if place.upperHalf, window.start(of: rows.count) == 0 { readEarlier() }
                    window.ended(at: place, of: rows.count)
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

    // setExpanded opens or closes a reasoning, tool, or message row. Opening
    // one holds the view still in the same update, so its content opens
    // below its header.
    private func setExpanded(_ id: Row.ID, _ open: Bool) {
        if open {
            expanded.insert(id)
            follow.opened()
        } else {
            expanded.remove(id)
        }
    }
}

// WorkingRow is a spinner while the turn runs with no tool call unfinished.
private struct WorkingRow: View {
    var body: some View {
        ProgressView().controlSize(.small)
            .accessibilityLabel("Working")
            .accessibilityIdentifier("row-working")
    }
}

private extension Row.Kind {
    var isToolRow: Bool {
        switch self {
        case .ended: true
        case .tool(let call): call.shown == nil
        default: false
        }
    }

    // accessibilityIdentifier names the row's kind for UI tests.
    var accessibilityIdentifier: String {
        switch self {
        case .input: "row-input"
        case .received: "row-received"
        case .inputImages: "row-input-images"
        case .reply, .replyTail: "row-reply"
        case .reasoning: "row-reasoning"
        case .tool: "row-tool"
        case .ended: "row-ended"
        case .notice: "row-notice"
        case .error: "row-error"
        }
    }
}

private extension ToolCall {
    // shown is the image the call shows the user, and its caption.
    var shown: (image: String, caption: String)? {
        if case .shown(let image, let caption)? = output { (image, caption) } else { nil }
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
private func gap(above row: Row, after previous: Row?) -> CGFloat {
    guard let previous, !row.isBlank else { return 0 }
    switch (previous.kind, row.kind) {
    case (.input, .inputImages(_, false)), (.received, .inputImages(_, false)): return 8
    case (.reply, .reply), (.reply, .replyTail): return 10
    default: return previous.kind.isToolRow && row.kind.isToolRow ? 8 : 20
    }
}

// Read the observable row here, not in the transcript's ForEach. A text
// delta does not rebuild the list, composer, or Session menu.
private struct ObservedRowView: View {
    let row: LiveRow
    let previous: LiveRow?
    let directory: String
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        RowView(row: row.value, gap: gap(above: row.value, after: previous?.value), directory: directory,
                awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
            .equatable()
    }
}

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat
    // directory is a value, so == sees the session move and a tool row
    // re-renders its path.
    let directory: String
    // awaiting holds the tool calls whose approvals wait on the user. It is a
    // value, so == sees an approval arrive or end and a tool row re-renders.
    let awaiting: Set<String>
    // expanded is whether a reasoning, tool, or message row is open, and
    // setExpanded opens or closes it. Other rows ignore both. expanded is a
    // value, so == sees a toggle and the row re-renders.
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    nonisolated static func == (a: RowView, b: RowView) -> Bool {
        a.row == b.row && a.gap == b.gap && a.directory == b.directory && a.awaiting == b.awaiting
            && a.expanded == b.expanded
    }

    var body: some View {
        RowContent(
            kind: row.kind, directory: directory, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
            .padding(.top, gap)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(row.kind.accessibilityIdentifier)
    }
}

private struct RowContent: View {
    let kind: Row.Kind
    var directory = ""
    var awaiting: Set<String> = []
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        switch kind {
        case .input(let chunk):
            MarkdownView(blocks: chunk).promptBubble()
        case .received(let sender, let text):
            MessageView(
                icon: RowIcon(symbol: "envelope").foregroundStyle(.secondary), header: "From: \(sender)", text: text,
                expanded: expanded, setExpanded: setExpanded)
        case .inputImages(let ids, _):
            StoredImagesView(ids: ids)
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .reply(let chunk):
            MarkdownView(blocks: chunk)
        case .replyTail(let text):
            if !text.allSatisfy(\.isWhitespace) {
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
        case .tool(let call):
            if let (image, caption) = call.shown {
                ShownImageView(id: image, caption: caption)
            } else {
                ToolRow(
                    display: ToolDisplay(call, directory: directory), status: call.status,
                    // An ID is unique only within a turn, and only a call of
                    // the turn under way runs.
                    waiting: call.status == .running && awaiting.contains(call.key.call),
                    expanded: expanded, setExpanded: setExpanded)
            }
        case .ended(let command):
            ToolRow(
                display: ToolDisplay(command), status: command.status, expanded: expanded, setExpanded: setExpanded)
        case .notice(let text):
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                RowIcon(symbol: "info.circle")
                Text(text)
            }
            .foregroundStyle(.secondary)
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
        }
    }
}

// QueuedView is a message the agent has not taken yet, dimmed, drawn as the
// rows it becomes. gap is the space above it, none at the top of the
// transcript.
private struct QueuedView: View {
    let message: Message
    let gap: CGFloat
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(messageRows(message).enumerated()), id: \.offset) { _, kind in
                RowContent(kind: kind, expanded: expanded, setExpanded: { expanded = $0 })
            }
        }
        .queued(gap: gap)
    }
}

// QueuedPrompt is the prompt on its way to a session being created, with its
// attachments.
private struct QueuedPrompt: View {
    let prompt: Outgoing
    let gap: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !prompt.text.allSatisfy(\.isWhitespace) { MarkdownView(blocks: parseMarkdown(prompt.text)) }
            if !prompt.images.isEmpty {
                HStack(spacing: 8) {
                    ForEach(Array(prompt.images.enumerated()), id: \.element.id) { index, attachment in
                        Thumbnail(attachment: attachment).equatable()
                            .accessibilityLabel("Image \(index + 1) of \(prompt.images.count)")
                    }
                }
            }
        }
        .promptBubble()
        .queued(gap: gap)
    }
}

private extension View {
    func queued(gap: CGFloat) -> some View {
        opacity(0.5)
            .padding(.top, gap)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("row-pending")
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
