import OxKit
import SwiftUI

// DetailView shows the selected session's transcript, titled with its label
// and directory.
struct DetailView: View {
    let store: Store

    var body: some View {
        content
            .safeAreaInset(edge: .bottom) {
                if let session, !session.archived, composing {
                    ComposerView(store: store, session: session)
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
                TranscriptView(transcript: previous, state: session?.state, pending: pending)
            case .loading:
                ProgressView()
            case .failed(_, let message):
                ContentUnavailableView(
                    "Can’t Load Session", systemImage: "exclamationmark.triangle", description: Text(message))
            case .live(let id, let transcript):
                TranscriptView(transcript: transcript, state: session?.state, pending: pending)
                    .id(id)
            }
        }
    }
}

// TranscriptView lays out a transcript's rows lazily, starting at its bottom.
// At its bottom it follows new output; scrolled up, it holds still and offers
// a button back to the bottom.
struct TranscriptView: View {
    let transcript: Transcript
    let state: SessionState?
    // pending is the prompt sent and not yet taken, unless the transcript's
    // queue already shows it.
    let pending: Outgoing?
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var atBottom = true

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(transcript.rows) { row in
                    RowView(row: row).equatable()
                }
                ForEach(Array(transcript.queued.enumerated()), id: \.offset) { _, input in
                    QueuedView(input: input)
                }
                if let pending, !transcript.queued.contains(where: { $0.messageID == pending.id }) {
                    QueuedView(input: Input(messageID: pending.id, text: pending.text))
                }
                if working {
                    ProgressView().controlSize(.small).padding(.vertical, 8)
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
        guard state == .running || state == .requiresAction else { return false }
        switch transcript.rows.last?.kind {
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

struct RowView: View, Equatable {
    let row: Row

    var body: some View {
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
            .padding(.top, first ? 12 : 0)
        case .reply(let chunk):
            MarkdownView(blocks: chunk).padding(.vertical, 6)
        case .replyTail(let text):
            if !text.allSatisfy(\.isWhitespace) {
                MarkdownView(blocks: parseMarkdown(text)).padding(.vertical, 6)
            }
        case .reasoning(let text):
            DisclosureGroup {
                MarkdownView(blocks: parseMarkdown(text)).foregroundStyle(.secondary)
            } label: {
                Text("Reasoning").foregroundStyle(.secondary)
            }
            .padding(.vertical, 6)
        case .tool(let tool):
            ToolView(tool: tool).padding(.vertical, 4)
        case .error(let text):
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .padding(.vertical, 6)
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
        .padding(.top, 12)
    }
}
