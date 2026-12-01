import OxKit
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label
// and directory, with the composer beneath it, or for an archived session an
// Unarchive button.
struct DetailView: View {
    let store: Store

    var body: some View {
        content
            .safeAreaInset(edge: .bottom) {
                if let session, composing {
                    if session.archived {
                        Button("Unarchive") { store.unarchive(session.id) }
                            .disabled(!store.canUnarchive(session.id))
                            .frame(maxWidth: .infinity)
                            .padding(12)
                            .background(.bar)
                    } else {
                        ComposerView(store: store, session: session)
                    }
                }
            }
            .navigationTitle(session?.label ?? "Ox")
            .navigationSubtitle(session?.directory ?? "")
    }

    private var session: Session? {
        store.selection.flatMap { store.listing?.sessions[$0] }
    }

    // composing is whether a transcript shows, which the composer sits under.
    private var composing: Bool {
        switch store.transcript {
        case .live, .loading(_, _, _?): true
        default: false
        }
    }

    private var pending: Outgoing? { session.flatMap { store.chat($0.id).outgoing } }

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
                TranscriptView(store: store, session: session?.id, transcript: previous, state: session?.state, pending: pending)
            case .loading:
                ProgressView()
            case .failed(_, let message):
                ContentUnavailableView(
                    "Can’t Load Session", systemImage: "exclamationmark.triangle", description: Text(message))
            case .live(let id, let transcript):
                TranscriptView(store: store, session: id, transcript: transcript, state: session?.state, pending: pending)
                    .id(id)
            }
        }
    }
}

// TranscriptView lays out a transcript's rows lazily, starting at its bottom.
// At its bottom it follows new output; scrolled up, it holds still and offers
// a button back to the bottom.
struct TranscriptView: View {
    let store: Store
    let session: String?
    let transcript: Transcript
    let state: SessionState?
    // pending is the prompt sent and not yet taken, unless the transcript's
    // queue already shows it.
    let pending: Outgoing?
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var atBottom = true
    // expanded holds the ids of the work groups the user opened. The lazy
    // stack recycles row views, so the view cannot keep it.
    @State private var expanded: Set<Int> = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(transcript.rows.enumerated()), id: \.element.id) { i, row in
                    let above = gap(above: row, after: i > 0 ? transcript.rows[i - 1] : nil)
                    if case .work(let work) = row.kind {
                        WorkView(work: work, space: above, expanded: Binding(
                            get: { expanded.contains(row.id) },
                            set: { if $0 { expanded.insert(row.id) } else { expanded.remove(row.id) } }))
                    } else {
                        RowView(row: row, gap: above).equatable()
                    }
                }
                ForEach(Array(transcript.queued.enumerated()), id: \.offset) { _, input in
                    QueuedView(input: input)
                }
                if let pending, !transcript.queued.contains(where: { $0.messageID == pending.id }) {
                    QueuedView(input: Input(messageID: pending.id, text: pending.text))
                }
                if working {
                    ProgressView().controlSize(.small).padding(.top, 20)
                }
            }
            .textSelection(.enabled)
            .padding(20)
            .frame(maxWidth: 800, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .onScrollGeometryChange(for: Extent.self) { geometry in
            Extent(
                atBottom: geometry.visibleRect.maxY >= geometry.contentSize.height - 8,
                visibleMaxY: geometry.visibleRect.maxY,
                height: geometry.contentSize.height)
        } action: { old, new in
            // Content that grows or is measured below a view that still
            // shows the old bottom keeps the view at the bottom. A scroll up
            // in the same update moves the visible rect off the old bottom,
            // and the view stays where the user put it.
            if new.height != old.height, new.visibleMaxY >= old.height - 8 {
                position.scrollTo(edge: .bottom)
                atBottom = true
            } else {
                atBottom = new.atBottom
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if !atBottom {
                Button {
                    position.scrollTo(edge: .bottom)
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

    // working is whether the session is working with no output showing that
    // it is: no reply or reasoning streaming and no tool running.
    private var working: Bool {
        // An approval waiting in the composer shows that the session waits.
        guard state == .running || state == .requiresAction, session.map(store.waiting)?.isEmpty ?? true else {
            return false
        }
        switch transcript.lastItem?.kind {
        case .replyTail, .reasoning: return false
        case .tool(let tool): return tool.outcome != .running
        default: return true
        }
    }

    private struct Extent: Equatable {
        let atBottom: Bool
        let visibleMaxY: CGFloat
        let height: CGFloat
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
    case (.input, .input(_, _, false)): return 0
    case (.reply, .reply), (.reply, .replyTail): return 10
    case (.tool, .tool), (.tool, .reasoning), (.reasoning, .tool), (.reasoning, .reasoning): return 6
    default: return 20
    }
}

struct RowView: View, Equatable {
    let row: Row
    let gap: CGFloat

    var body: some View {
        content.padding(.top, gap)
    }

    @ViewBuilder private var content: some View {
        switch row.kind {
        case .input(let header, let chunk, let first):
            VStack(alignment: .leading, spacing: 6) {
                if let header {
                    Text(header).font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                }
                MarkdownView(blocks: chunk)
            }
            .padding(.horizontal, 12)
            .padding(.top, first ? 10 : 0)
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.fill.quaternary)
        case .reply(let chunk):
            MarkdownView(blocks: chunk)
        case .replyTail(let text):
            if !text.allSatisfy(\.isWhitespace) {
                MarkdownView(blocks: parseMarkdown(text))
            }
        case .reasoning(let text):
            DisclosureGroup {
                MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
            } label: {
                Text("Reasoning").foregroundStyle(.secondary)
            }
        case .tool(let tool):
            ToolView(tool: tool)
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
        case .work:
            EmptyView()
        }
    }
}

// WorkView is a turn's work folded under a header. Collapsed, it shows the
// latest item while the turn runs and the final reply once it has ended.
// Expanded, it shows every item and then the final reply.
struct WorkView: View {
    let work: Work
    let space: CGFloat
    @Binding var expanded: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                expanded.toggle()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                    title
                }
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded || !work.final.isEmpty || work.ended == nil {
                Divider()
            }
            if expanded {
                let rows = work.items + work.final
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    RowView(row: row, gap: gap(above: row, after: i > 0 ? rows[i - 1] : nil)).equatable()
                }
            } else if work.ended == nil {
                if let latest = work.items.last(where: { !isBlankTail($0) }) { Latest(row: latest) }
            } else {
                ForEach(Array(work.final.enumerated()), id: \.element.id) { i, row in
                    RowView(row: row, gap: gap(above: row, after: i > 0 ? work.final[i - 1] : nil)).equatable()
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

    var body: some View {
        switch row.kind {
        case .tool(let tool):
            ToolView(tool: tool)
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

struct ToolView: View {
    let tool: Tool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            switch tool.outcome {
            case .running:
                ProgressView().controlSize(.mini)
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

// QueuedView is an input the harness has not taken yet, dimmed.
struct QueuedView: View {
    let input: Input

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
                Text(input.text)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.fill.quaternary)
        .opacity(0.5)
        .padding(.top, 20)
    }
}
