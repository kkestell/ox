import OxKit
import QuickLook
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label,
// with the composer beneath it. Images dropped on it attach to the composer's
// prompt, and a stored image the user opens shows in Quick Look. With a
// new-session draft selected, it shows the draft. On the Mac, toolbar buttons
// show the session's panels one at a time in the inspector. On iPhone, the
// session menu pushes a panel over the session. Files open in tabs beside the
// chat on the Mac and over the Files panel on iPhone.
struct DetailView: View {
    let store: Store
#if os(macOS)
    private enum Panel { case files, changes, processes }

    @State private var panel: Panel?
#else
    @State private var pages: [Page] = []
#endif

    var body: some View {
#if os(macOS)
        content
            .sessionTitle(title)
            .navigationSubtitle(subtitle)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Toggle(isOn: shows(.files)) { filesLabel }
                        .help("Files")
                        .accessibilityIdentifier("files")
                        .disabled(session == nil)
                }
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
                ToolbarItem(placement: .primaryAction) {
                    sessionMenu().disabled(session == nil)
                }
            }
            // The inspector is an inner split beside the transcript, and the
            // detail column's minimum width counts the inspector's width. Its
            // maximum keeps that minimum bounded, so the window's split views
            // settle when the sidebar or inspector opens or closes, the window
            // resizes, or the divider moves. Each panel has an inspector of its
            // own, which keeps the width the user gives it.
            .inspector(isPresented: shows(.files)) {
                FilesView(store: store)
                    .inspectorColumnWidth(min: 200, ideal: 260, max: 600)
            }
            .inspector(isPresented: shows(.changes)) {
                ChangesView(store: store)
                    .inspectorColumnWidth(min: 280, ideal: 480, max: 1000)
            }
            .inspector(isPresented: shows(.processes)) {
                ProcessesView(store: store)
                    .inspectorColumnWidth(min: 200, ideal: 260, max: 400)
            }
#else
        NavigationStack(path: $pages) {
            content
                .toolbar {
                    if let session {
                        ToolbarItem(placement: .topBarTrailing) {
                            ProcessCount(starts: session.processStarts) { count in
                                sessionMenu(processCount: count)
                            }
                        }
                    }
                }
                .navigationDestination(for: Page.self) { page in
                    switch page {
                    case .files:
                        FilesView(store: store)
                            .navigationTitle("Files")
                            .navigationSubtitle(session?.label ?? "")
                            .navigationBarTitleDisplayMode(.inline)
                    case .file(let path, let lines):
                        FilePage(store: store, path: path, lines: lines)
                            .navigationTitle(folderName(path))
                            .navigationSubtitle(folder(of: path))
                            .navigationBarTitleDisplayMode(.inline)
                    case .changes:
                        ChangesView(store: store)
                            .navigationTitle("Changes")
                            .navigationBarTitleDisplayMode(.inline)
                    case .processes:
                        ProcessesView(store: store)
                            .navigationTitle("Processes")
                            .navigationSubtitle(session?.label ?? "")
                            .navigationBarTitleDisplayMode(.inline)
                    }
                }
        }
        .onChange(of: store.selection) { pages = [] }
        .onChange(of: pages) {
            store.endFind()
            store.chatCovered = switch pages.first {
            case .files, .file: true
            case .changes, .processes, nil: false
            }
        }
#endif
    }

    @ViewBuilder private var content: some View {
#if os(macOS)
        // One view for sessions and drafts alike. Swapping it as an inspector
        // closes sends the window's layout around until AppKit ends the app.
        PanesView(store: store)
#else
        if let draft = store.shownNewSession, store.canNewSession {
            DraftView(store: store, draft: draft)
        } else {
            SessionContent(store: store) { pages.append(.file($0, $1)) }
                .sessionTitle(session?.label ?? "Ox")
                .navigationSubtitle(subtitle)
        }
#endif
    }

    private func sessionMenu(processCount count: Int = 0) -> some View {
        Menu {
#if os(iOS)
            Button { pages = [.files] } label: { filesLabel }
            Button { pages = [.changes] } label: { changesLabel }
            Button { pages = [.processes] } label: { ProcessesButtonLabel(count: count) }
            Button("Find", systemImage: "magnifyingglass") { store.startFind() }
            Divider()
#endif
            SessionActions(store: store, session: session?.id)
        } label: {
            Label("Session", systemImage: "ellipsis")
#if os(iOS)
                .accessibilityLabel(count > 0 ? "Session · Processes · \(count) running" : "Session")
#endif
        }
#if os(iOS)
        .badge(count)
#endif
        .menuIndicator(.hidden)
        .help("Session")
    }

    private var filesLabel: some View {
        Label("Files", systemImage: "folder")
    }

    private var changesLabel: some View {
        Label("Changes", systemImage: "arrow.triangle.branch")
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

#if os(macOS)
    private var title: String {
        store.shownNewSession != nil ? "New Session" : session?.label ?? "Ox"
    }
#endif

    private func folderName(_ path: String) -> String { URL(filePath: path).lastPathComponent }

#if os(iOS)
    // folder is the file's folder from where the session works, or that
    // directory's own name.
    private func folder(of path: String) -> String {
        let folder = URL(filePath: path).deletingLastPathComponent().path
        guard let directory = session?.directory, folder != directory else { return folderName(folder) }
        return shortPath(folder, in: directory)
    }
#endif

    // subtitle is where the session works: its workspace, and its folder if
    // that is another.
    private var subtitle: String {
        guard let session, let listing = store.listing,
            let workspace = listing.workspace(listing.workspace(of: session))
        else { return "" }
        if session.directory == workspace.path { return workspace.displayName }
        return "\(workspace.displayName) · \(folderName(session.directory))"
    }
}

#if os(macOS)
// The split view assigns the detail its size. Keep the transcript's
// content-driven layout and transactions out of the window's view graph.
struct ChatHostingView: NSViewRepresentable {
    let store: Store
    let addWorkspace: AddWorkspaceAction

    func makeNSView(context: Context) -> NSHostingView<ChatContent> {
        let view = NSHostingView(rootView: ChatContent(store: store, addWorkspace: addWorkspace))
        view.sizingOptions = []
        return view
    }

    func updateNSView(_ view: NSHostingView<ChatContent>, context: Context) {}
}

// ChatContent is the selected draft or session. It takes what a draft reads of
// the window's environment, which does not reach into a hosting view.
struct ChatContent: View {
    let store: Store
    let addWorkspace: AddWorkspaceAction

    var body: some View {
        if let draft = store.shownNewSession, store.canNewSession {
            DraftView(store: store, draft: draft)
                .environment(store)
                .environment(\.addWorkspace, addWorkspace)
        } else {
            SessionContent(store: store) { path, lines in store.arrange { $0.open(path, at: lines) } }
        }
    }
}
#else
// Page is what the iPhone pushes over the session.
enum Page: Hashable {
    case files
    // file is the file at the path, at the lines if there are some.
    case file(String, Lines?)
    case changes
    case processes
}
#endif

// SessionContent is the selected session's transcript and composer.
struct SessionContent: View {
    let store: Store
    // openFile opens the file at a path, at the lines if there are some.
    let openFile: (String, Lines?) -> Void

    var body: some View {
        let session = session
        let dropAttachment: (@MainActor () -> AttachmentCompletion)? = if let session, composing, !session.archived {
            { store.beginAttachment(session.id) }
        } else { nil }
        return VStack(spacing: 0) {
            content
                .safeAreaInset(edge: .top, spacing: 0) {
                    VStack(spacing: 0) {
#if os(macOS)
                        if let find = store.find {
                            FindBar(store: store, find: find).background(.bar)
                            Divider()
                        }
#endif
                        DetailStatus(store: store)
                    }
                }
                .safeAreaBar(edge: .bottom) {
                    if let session, composing, !finding {
                        ComposerView(store: store, session: session.id)
                            // Each session gets its own editor, which takes focus
                            // as soon as the session is selected.
                            .id(session.id)
                    }
                }
            if let session, composing, !finding {
                StatusLine(store: store, session: session.id, limits: session.archived ? [] : store.limits(session.id))
                    .disabled(session.archived)
                    .opacity(session.archived ? 0.5 : 1)
            }
        }
#if os(iOS)
        .background { FindNavigator(store: store, find: store.find) }
#endif
        .droppingImages(beginAttachment: dropAttachment)
        .quickLookPreview(Binding(get: { store.shownImage }, set: { if $0 == nil { store.dismissImage() } }))
        .environment(store)
        .environment(\.openURL, OpenURLAction { link in
            guard let file = linkedFile(link) else { return .systemAction }
            openFile(file.path, file.lines)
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

    // finding is whether the iPhone's find navigator has the composer's place.
    private var finding: Bool {
#if os(iOS)
        store.find != nil
#else
        false
#endif
    }

    private var awaiting: Set<String> { session.map { store.awaiting($0.id) } ?? [] }

    @ViewBuilder private var content: some View {
        if store.listing == nil {
            NoListing(store: store, title: "Can’t Connect to oxd")
        } else if let shown = store.transcript.shown {
            // One view shows the session across a reload, so its scroll
            // position and opened rows stay.
            TranscriptView(
                transcript: shown.transcript, awaiting: awaiting, acting: store.chat(shown.id).acting,
                directory: store.listing?.sessions[shown.id]?.directory ?? "",
                working: store.showsWorking(shown.id), covered: store.chatCovered, found: store.found,
                find: store.find,
                readEarlier: store.readEarlier)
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

// DetailStatus is what is wrong with all that shows below it: that the link is
// down, or else what is wrong with the session's agent.
private struct DetailStatus: View {
    let store: Store

    var body: some View {
        if store.reconnecting {
            bar(ConnectingLabel())
        } else if let failure = store.selectedSession.flatMap(store.agentFailure) {
            bar(Label(failure, systemImage: "exclamationmark.triangle")
                .font(.callout)
                .foregroundStyle(.red)
                .textSelection(.enabled))
        }
    }

    private func bar(_ status: some View) -> some View {
        status
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(.bar)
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
                .safeAreaInset(edge: .top, spacing: 0) { DetailStatus(store: store) }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    DraftRows(store: store, draft: draft)
                }
                .safeAreaBar(edge: .bottom) {
                    ComposerView(store: store, session: draft.id)
                        // Each draft gets its own editor, which takes focus each
                        // time the draft appears.
                        .id(draft.id)
                }
            StatusLine(store: store, session: draft.id, limits: store.limits(draft.id))
                .disabled(store.creating(draft.id))
        }
        .droppingImages { store.beginAttachment(draft.id) }
        .sessionTitle("New Session")
    }
}

// DraftRows are what keeps the draft from its model, if anything does, and its
// choices above the composer, as Codex shows them: the workspace, a row that
// opens a menu of its choices.
private struct DraftRows: View {
    let store: Store
    let draft: NewSession
    @Environment(\.addWorkspace) private var addWorkspace

    var body: some View {
        let form = draft.form
        let workspaces = byName(store.listing?.workspaces ?? [])
        VStack(alignment: .leading, spacing: 12) {
            if let model = store.missingModel(draft.id) {
                Text("\(model) is no longer available. Choose another model to send this draft.")
                    .modifier(DraftNotice())
            }
            if let failure = store.modelsFailure(draft.id) {
                HStack {
                    Text(failure)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .modifier(DraftNotice())
                    Button("Retry", action: store.retryModels)
                        .buttonStyle(.bordered)
                        .disabled(!store.link.isUp)
                }
            }
            Menu {
                Picker("Workspace", selection: workspace) {
                    ForEach(workspaces) { workspace in
                        Text(pickerLabel(workspace, among: workspaces)).tag(workspace.id)
                    }
                }
                .pickerStyle(.inline)
                Divider()
                Button("Add Workspace…", systemImage: "folder.badge.plus") { addWorkspace(for: draft.id) }
                    .disabled(!store.canAddWorkspace)
            } label: {
                row(workspaces.first { $0.id == form.workspaceID }
                    .map { pickerLabel($0, among: workspaces) } ?? "Workspace", systemImage: "folder")
            }
            .accessibilityIdentifier("draft-workspace")
            .settingsMenuStyle()
        }
        .disabled(store.creating(draft.id))
        .padding(.top, 12)
        .frame(maxWidth: 800, alignment: .leading)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
    }

    private var workspace: Binding<String> {
        Binding(
            get: { draft.form.workspaceID },
            set: {
                var form = draft.form
                form.workspaceID = $0
                store.editNewSession(draft.id, form)
            })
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

private struct DraftNotice: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.callout).foregroundStyle(.secondary).padding(.horizontal, 6)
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
    // directory is the session's directory, which tool rows show paths
    // relative to.
    var directory = ""
    // working is whether the transcript says that the session works.
    var working = false
    // covered is whether the user can't see the transcript for another view.
    var covered = false
    // found is what a search led to, which the view scrolls to and highlights.
    var found: Found? = nil
    // find is what the user finds in the transcript. The view highlights its
    // matches, and scrolls to the one they are at unless it shows.
    var find: Find? = nil
    // readEarlier asks for the rows before the transcript's first, while it
    // has any.
    var readEarlier: () -> Void = {}
    @State private var position = ScrollPosition()
    @State private var follow = Follow()
#if os(macOS)
    @State private var window = Window(minimum: 12)
#else
    @State private var window = Window(minimum: 40)
#endif
    // expanded holds the ids of the tool and message rows
    // the user opened, which stay open while their rows are outside the window.
    @State private var expanded: Set<Row.ID> = []
    // bottomShows is whether the bottom is in view.
    @State private var bottomShows = true
    @State private var matchPlace = MatchPlace()

    var body: some View {
        let rows = transcript.rows
        let foundRow = found.flatMap(transcript.row)
        let goal = find.flatMap { find in
            find.current.flatMap { transcript.row(of: $0, find) }.map { Goal(row: $0, visit: find.visits) }
        }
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
                        transcript: transcript, row: row, previous: i > 0 ? rows[i - 1] : nil,
                        directory: directory, awaiting: awaiting,
                        expanded: expanded.contains(row.id), setExpanded: { setExpanded(row.id, $0) })
                        .environment(\.marks, marks(of: row.id, foundRow))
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
            // So position can scroll to a row.
            .scrollTargetLayout()
            .environment(\.agentDirectory, directory)
            .textSelection(.enabled)
            .padding(20)
            .frame(maxWidth: 800, alignment: .leading)
            .frame(maxWidth: .infinity)
            .onCurrentMatch { place in
                matchPlace.match = place
                if matchPlace.awaited, place != nil { showMatch() }
            }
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
        .task(id: foundRow) { if let foundRow { reveal(foundRow) } }
        .task(id: goal) { if let goal { goToMatch(in: goal.row) } }
        .onScrollGeometryChange(for: CGRect.self, of: shown) { old, new in
            matchPlace.shown = new
            // The iPhone's keyboard can cover the match as it comes.
            if old.height != new.height, matchPlace.kept { showMatch() }
        }
        .onScrollGeometryChange(for: Bool.self, of: { bottomGap($0) <= 8 }) { bottomShows = $1 }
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
            let bottom = next.moved(from: old, to: new, covered: covered)
            if next != follow { follow = next }
            if bottom {
                position.scrollTo(edge: .bottom)
            } else if window.extending, let top = window.laidOut(from: old, to: new) {
                position.scrollTo(y: top)
            } else if next.rests, old.top > 1, new.top <= 1 {
                // The iPhone status-bar tap ends here with no scroll phase.
                rested(at: new, of: rows.count)
            }
        }
        .onScrollPhaseChange { old, new, context in
            if new.byUser && !old.byUser {
                matchPlace.awaited = false
                matchPlace.kept = false
                follow.began()
            } else if new == .idle {
                if follow.ended(gap: bottomGap(context.geometry)) {
                    returnToBottom()
                } else {
                    rested(at: place(context.geometry), of: rows.count)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if follow.rests && !bottomShows {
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

    // rested brings in earlier rows for a scroll that ended above the bottom
    // at place, with count rows.
    private func rested(at place: Follow.Place, of count: Int) {
        if place.upperHalf, window.start(of: count) == 0 { readEarlier() }
        window.ended(at: place, of: count)
    }

    // reveal scrolls to a row a search found, opened if it was closed, and holds
    // the view there.
    private func reveal(_ id: Row.ID) {
        guard let index = transcript.rows.firstIndex(where: { $0.id == id }) else { return }
        if case .received = transcript.rows[index].kind { expanded.insert(id) }
        follow.sought()
        window.reveal(index, of: transcript.rows.count)
        position.scrollTo(id: id, anchor: .center)
    }

    // marks are what a row highlights: what the user finds, or else what a
    // search found.
    private func marks(of row: Row.ID, _ foundRow: Row.ID?) -> Marks {
        if let marks = find.flatMap({ transcript.marks(of: row, $0) }) { return marks }
        return found.map { row.position == foundRow?.position ? .words($0.words) : .none } ?? .none
    }

    // goToMatch goes to the match that the user is at, which is in row. Where in
    // it is known once the row shows.
    private func goToMatch(in row: Row.ID) {
        matchPlace.kept = true
        if matchPlace.match != nil {
            follow.sought()
            showMatch()
        } else {
            matchPlace.awaited = true
            reveal(row)
        }
    }

    // showMatch scrolls to the match that the user is at, unless it shows.
    private func showMatch() {
        guard let match = matchPlace.match else { return }
        matchPlace.awaited = false
        let shown = matchPlace.shown
        if match.minY < shown.minY || match.maxY > shown.maxY {
            position.scrollTo(y: max(0, match.midY - shown.height / 2))
        }
    }

    // shown is the part of the content in view, past what covers its edges.
    private func shown(_ geometry: ScrollGeometry) -> CGRect {
        geometry.visibleRect.inset(top: geometry.contentInsets.top, bottom: geometry.contentInsets.bottom)
    }

    // returnToBottom follows again and scrolls to the bottom edge.
    private func returnToBottom() {
        matchPlace.kept = false
        follow.returned()
        position.scrollTo(edge: .bottom)
    }

    // setExpanded opens or closes a tool or message row. Opening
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

// Goal is a time that the user went to a match, in a row.
private struct Goal: Equatable {
    let row: Row.ID
    let visit: Int
}

// MatchPlace is where the match that the user is at is in the content, once it
// is laid out, and what of the content is in view. No view reads it to draw.
@MainActor
private final class MatchPlace {
    var match: CGRect?
    var shown = CGRect.zero
    // awaited is whether the view goes to the match once it is laid out.
    var awaited = false
    // kept is whether the match stays in view, until the reader scrolls.
    var kept = false
}

private extension CGRect {
    func inset(top: CGFloat, bottom: CGFloat) -> CGRect {
        CGRect(x: minX, y: minY + top, width: width, height: height - top - bottom)
    }
}

// WorkingRow is a spinner and “Working…” while the turn runs with no tool call unfinished.
private struct WorkingRow: View {
    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.small).accessibilityHidden(true)
            Text("Working…").foregroundStyle(.secondary)
        }
        .accessibilityIdentifier("row-working")
    }
}

private extension Row.Kind {
    var isToolRow: Bool {
        switch self {
        case .ended, .job: true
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
        case .job: "row-job"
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
    let transcript: LiveTranscript
    let row: LiveRow
    let previous: LiveRow?
    let directory: String
    let awaiting: Set<String>
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        let content = RowView(
            row: row.value, gap: gap(above: row.value, after: previous?.value), directory: directory,
            awaiting: awaiting, expanded: expanded, setExpanded: setExpanded).equatable()
        switch row.kind {
        case .reply, .replyTail:
#if os(macOS)
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay { ReplyMenu(copy: copyMarkdown) }
#else
            content.contextMenu {
                Button("Copy as Markdown", systemImage: "doc.on.doc", action: copyMarkdown)
            }
#endif
        default: content
        }
    }

    private func copyMarkdown() {
        guard let text = transcript.replyMarkdown(for: row.id) else { return }
#if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
#else
        UIPasteboard.general.string = text
#endif
    }
}

#if os(macOS)
// ReplyMenu opens a menu of Copy as Markdown on a right-click anywhere on the
// reply under it. A contextMenu would open only between the reply's texts, as
// selectable text opens a menu of its own.
private struct ReplyMenu: NSViewRepresentable {
    let copy: () -> Void

    func makeNSView(context: Context) -> MenuView { MenuView() }

    func updateNSView(_ view: MenuView, context: Context) { view.copyReply = copy }

    final class MenuView: NSView {
        var copyReply: () -> Void = {}

        // Only the click that opens the menu stops here.
        override func hitTest(_ point: NSPoint) -> NSView? {
            guard let event = NSApp.currentEvent else { return nil }
            let opensMenu = event.type == .rightMouseDown
                || event.type == .leftMouseDown && event.modifierFlags.contains(.control)
            return opensMenu ? super.hitTest(point) : nil
        }

        override func menu(for event: NSEvent) -> NSMenu? {
            let menu = NSMenu()
            // Without the Services of other apps.
            menu.allowsContextMenuPlugIns = false
            let item = NSMenuItem(title: "Copy as Markdown", action: #selector(copyAsMarkdown), keyEquivalent: "")
            item.image = NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil)
            item.target = self
            menu.addItem(item)
            return menu
        }

        @objc private func copyAsMarkdown() { copyReply() }
    }
}
#endif

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat
    // directory is a value, so == sees the session move and a tool row
    // re-renders its path.
    let directory: String
    // awaiting holds the tool calls whose approvals wait on the user. It is a
    // value, so == sees an approval arrive or end and a tool row re-renders.
    let awaiting: Set<String>
    // expanded is whether a tool or message row is open, and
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
        case .input(let text):
            PlainText(text: text).promptBubble()
        case .received(let sender, let text):
            MessageView(sender: sender, text: text, expanded: expanded, setExpanded: setExpanded)
        case .inputImages(let ids, _):
            StoredImagesView(ids: ids)
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .reply(let chunk):
            MarkdownView(blocks: chunk)
        case .replyTail(let text):
            if !text.allSatisfy(\.isWhitespace) {
                MarkdownView(blocks: parseMarkdown(text))
                    // It changes too often to look for its files.
                    .environment(\.agentDirectory, nil)
            }
        case .reasoning(let text):
            MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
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
        case .job(let job):
            ToolRow(display: ToolDisplay(job), status: .done, expanded: expanded, setExpanded: setExpanded)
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
            if !prompt.text.allSatisfy(\.isWhitespace) { PlainText(text: prompt.text) }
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

// MessageView is a message from another session: who sent it, then its text's
// first line. One of more than one line opens to its whole text.
private struct MessageView: View {
    let sender: String
    let text: String
    let expanded: Bool
    let setExpanded: (Bool) -> Void

    var body: some View {
        let excerpt = Excerpt(text)
        let opens = !excerpt.rest.isEmpty
        DisclosureRow(opens: opens, expanded: expanded, setExpanded: setExpanded) {
            RowIcon(symbol: "envelope").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 4) {
                Text("From: \(sender)").fontWeight(.medium)
                if !expanded {
                    LinkedText(excerpt.first).lineLimit(opens ? 1 : nil).truncationMode(.tail)
                        .foregroundStyle(.secondary)
                }
            }
        } content: {
            MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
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
    func promptBubble() -> some View {
        BubbleLayout(fraction: 0.85) {
            padding(.horizontal, 14)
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
