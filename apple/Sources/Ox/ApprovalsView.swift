import OxKit
import SwiftUI

// ApprovalsView is the calls waiting for approval, oldest first, each on a
// card above the composer. Together they scroll past a height that leaves the
// composer and Stop in reach.
struct ApprovalsView: View {
    let store: Store
    let session: String

    var body: some View {
        let approvals = store.waiting(session)
        if !approvals.isEmpty {
            LimitedScroll(limit: 420) {
                VStack(spacing: 8) {
                    ForEach(approvals) { approval in
                        ApprovalCard(store: store, session: session, approval: approval)
                            .padding(boxPadding)
                            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: boxCornerRadius))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: boxCornerRadius))
        }
    }
}

// ApprovalCard shows the call, then a reply field, Deny, and Allow, with Allow
// prominent. Return alone does not allow, since the card can arrive while the
// user is typing a prompt. Text typed in the reply field denies with the reply
// as the agent's message; Return in the field sends it.
private struct ApprovalCard: View {
    let store: Store
    let session: String
    let approval: Approval

    private var draft: ApprovalDraft { store.draft(session, approval) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            call
            HStack(spacing: 8) {
                replyField
                buttons
            }
            .disabled(!store.canAnswer(session, approval))
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Approve \(approval.label)")
        .accessibilityIdentifier("permission-request")
    }

    private var replyField: some View {
        TextField(
            "Why not? (optional)",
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
#if os(iOS)
            .buttonStyle(.glass)
#endif
        Button("Allow") { store.allow(session, approval) }
            .controlSize(cardButtonSize)
#if os(macOS)
            .buttonStyle(.borderedProminent)
#else
            .buttonStyle(.glassProminent)
#endif
            .tint(AdaptiveColor.accent)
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
                    if !display.place.isEmpty {
                        Text("in \(display.place)\(display.note.isEmpty ? "" : ",")").foregroundStyle(.secondary)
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
