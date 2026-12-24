import UrKit
import SwiftUI

// FollowUpsView is the session's follow-ups, queued for after its turn, in
// urd's order: each numbered, with its text on one line and its image count,
// and buttons that edit and remove it. More than three collapse behind a
// toggle unless one is being edited. The one being edited is left out, and
// the list hides when it was the only one.
struct FollowUpsView: View {
    let store: Store
    let session: String
    @State private var expanded = false

    var body: some View {
        let rows = store.followUps(session)
        let editing = store.followUpEditor(session)?.row.id
        if !rows.isEmpty, !(editing != nil && rows.count == 1) {
            let collapses = rows.count > 3 && editing == nil
            VStack(alignment: .leading, spacing: 4) {
                if collapses {
                    Button {
                        expanded.toggle()
                    } label: {
                        HStack(spacing: 4) {
                            Text("\(rows.count) queued messages")
                            Image(systemName: expanded ? "chevron.down" : "chevron.right")
                                .font(.caption)
                        }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                }
                if !collapses || expanded {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                        if row.id != editing {
                            FollowUpRow(store: store, session: session, row: row, number: index + 1)
                        }
                    }
                }
                if store.queueHeld(session) {
                    Text("The last turn failed, so the queue is held. Send a prompt to continue it.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Queued for later")
        }
    }
}

// FollowUpRow is one follow-up: its number, its text, its image count, and
// its edit and remove buttons. On iPhone the row itself edits it.
private struct FollowUpRow: View {
    let store: Store
    let session: String
    let row: FollowUp
    let number: Int

    var body: some View {
        HStack(spacing: 8) {
            Text("\(number)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
#if os(macOS)
            summary
            Button {
                store.openFollowUp(session, row)
            } label: {
                Image(systemName: "pencil")
            }
            .buttonStyle(.borderless)
            .disabled(!store.canOpenFollowUp(session))
            .help("Edit")
            .accessibilityLabel("Edit queued message \(number)")
#else
            Button {
                store.openFollowUp(session, row)
            } label: {
                summary.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!store.canOpenFollowUp(session))
            .accessibilityLabel(
                "Edit queued message \(number): \([row.text, imageCount].filter { !$0.isEmpty }.joined(separator: ", "))")
#endif
            Button {
                store.removeFollowUp(session, row)
            } label: {
                Image(systemName: "xmark")
            }
            .buttonStyle(.borderless)
            .disabled(!store.canEditFollowUps(session))
            .help("Remove")
            .accessibilityLabel("Remove queued message \(number)")
        }
    }

    // summary is the follow-up's text on one line and its image count.
    private var summary: some View {
        HStack(spacing: 6) {
            Text(row.text)
                .lineLimit(1)
                .truncationMode(.tail)
            if !row.images.isEmpty {
                Label("\(row.images.count)", systemImage: "photo")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel(imageCount)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // imageCount is the follow-up's images as words, empty without any.
    private var imageCount: String {
        switch row.images.count {
        case 0: ""
        case 1: "1 image"
        case let count: "\(count) images"
        }
    }
}
