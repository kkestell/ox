import UrKit
import SwiftUI

// PendingView is the session's oldest waiting approval, on a card above the
// prompt in the composer's box. Once it is answered or withdrawn, the next
// waiting approval takes its place.
struct PendingView: View {
    let store: Store
    let session: String
    let approval: Approval

    var body: some View {
        PermissionCardView(store: store, session: session, approval: approval)
            // The next approval starts with its own scroll offsets.
            .id(approval.id)
    }
}

// ApprovalCard is the card an approval shows on, in the composer's box: its
// content above its buttons. A part of the content that can grow long scrolls
// in a LimitedScroll, so the rest of the card stays in view.
private struct ApprovalCard<Content: View, Buttons: View>: View {
    @ViewBuilder let content: () -> Content
    @ViewBuilder let buttons: () -> Buttons

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
            buttons()
                .padding(.top, 12)
#if os(iOS)
                .buttonStyle(.glass)
#endif
        }
        .padding([.horizontal, .top], 6)
    }
}

// PermissionCardView shows the call, then Deny and Allow, with Allow
// prominent. Return alone does not allow, since the card can arrive while the
// user is typing a prompt. Text typed in the reply field denies with the reply
// as the agent's message; Return in the field sends it. On iPhone the buttons
// lead the row, away from the composer's Stop button beneath its trailing
// edge.
struct PermissionCardView: View {
    let store: Store
    let session: String
    let approval: Approval

    private var draft: ApprovalDraft { store.draft(session, approval) }

    var body: some View {
        ApprovalCard {
            VStack(alignment: .leading, spacing: 10) {
                Text("Allow \(approval.label)?").font(.headline)
                call
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("permission-request")
        } buttons: {
            HStack(spacing: 8) {
#if os(iOS)
                buttons
                replyField
#else
                replyField
                buttons
#endif
            }
            .disabled(!store.canAnswer(session, approval))
        }
    }

    private var replyField: some View {
        TextField(
            "Tell the agent what to do instead",
            text: Binding(
                get: { draft.reply },
                set: { reply in store.editDraft(session, approval) { $0.reply = reply } })
        )
        // The field is drawn as the platform draws a text field: bordered on
        // the Mac, a filled capsule on iPhone.
#if os(macOS)
        .textFieldStyle(.roundedBorder)
#else
        .textFieldStyle(.plain)
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .background(.fill.tertiary, in: Capsule())
#endif
        .onSubmit { if draft.replied { store.deny(session, approval) } }
    }

    @ViewBuilder private var buttons: some View {
        Button("Deny") { store.deny(session, approval) }
            .controlSize(cardButtonSize)
        Button("Allow") { store.allow(session, approval) }
            .controlSize(cardButtonSize)
#if os(macOS)
            .buttonStyle(.borderedProminent)
            .tint(AdaptiveColor.accent)
#endif
            .disabled(!store.canAllow(session, approval))
    }

    // call is what the call would do and to what, with the resolved path, the
    // change, file or command, and every other argument beneath. It scrolls
    // when long.
    private var call: some View {
        let directory = store.listing?.sessions[session]?.directory ?? ""
        let display = approval.display(directory: directory)
        return LimitedScroll(limit: 300) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(display.verb).fontWeight(.medium)
                    if !display.subject.isEmpty {
                        Text(display.subject).font(display.isCode ? .toolSummary : .tool)
                    }
                    if !display.note.isEmpty { Text(display.note).foregroundStyle(.secondary) }
                }
                .font(.tool)
                if !approval.path.isEmpty {
                    Text(approval.path).font(.smallCode).foregroundStyle(.secondary)
                }
                ToolBodies(bodies: display.bodies)
                ForEach(approval.otherArguments) { argument in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(argument.name).font(.caption).foregroundStyle(.secondary)
                        Text(verbatim: argument.value).font(.smallCode)
                    }
                }
            }
            .textSelection(.enabled)
        }
    }
}

private extension Store {
    // editDraft changes an approval's draft and writes it back.
    func editDraft(_ session: String, _ approval: Approval, _ edit: (inout ApprovalDraft) -> Void) {
        var next = draft(session, approval)
        edit(&next)
        setDraft(session, approval, next)
    }
}

#if os(macOS)
private let cardButtonSize = ControlSize.large
#else
private let cardButtonSize = ControlSize.regular
#endif
