import OxKit
import SwiftUI

// PendingView is the session's oldest waiting approval, on a card in the
// composer's box. It is a permission card or, for an
// AskUserQuestion call, a form. Once it is answered or withdrawn, the next
// waiting approval takes its place.
struct PendingView: View {
    let store: Store
    let session: String
    let approval: Approval

    var body: some View {
        Group {
            if let questions = approval.questions {
                QuestionFormView(store: store, session: session, approval: approval, questions: questions)
            } else {
                PermissionCardView(store: store, session: session, approval: approval)
            }
        }
        // The next approval starts with its own scroll offsets.
        .id(approval.id)
    }
}

// ApprovalCard is the card an approval shows on, in the composer's box: its
// content above its buttons. A part of the content that can grow long scrolls in a
// LimitedScroll, so the rest of the card stays in view.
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

// LimitedScroll shows its content at its own height up to limit, and
// scrolls it, clipped, beyond that.
private struct LimitedScroll<Content: View>: View {
    let limit: CGFloat
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, limit))
        .clipped()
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
                Text("Allow \(approval.label(store.oxTools))?").font(.headline)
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
            replyPrompt,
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
        .accessibilityIdentifier("permission-reply")
        .onSubmit { if draft.replied { store.deny(session, approval) } }
    }

    // replyPrompt names Claude in a Claude session, as Claude Code does.
    private var replyPrompt: String {
        store.listing?.sessions[session]?.harness == "claude"
            ? "Tell Claude what to do instead" : "Tell the agent what to do instead"
    }

    @ViewBuilder private var buttons: some View {
        Button("Deny") { store.deny(session, approval) }
            .controlSize(cardButtonSize)
        Button("Allow") { store.allow(session, approval) }
            .controlSize(cardButtonSize)
#if os(macOS)
            .buttonStyle(.borderedProminent)
#endif
            .disabled(!store.canAllow(session, approval))
    }

    // call is the tool call's subject, with its detail, such as a shell
    // call's whole command, beneath. A long detail scrolls.
    private var call: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let detail = approval.detail(store.oxTools) {
                Text(approval.subject(store.oxTools))
                LimitedScroll(limit: 160) {
                    Text(detail)
                        .font(.callout.monospaced())
                        .foregroundStyle(.secondary)
                }
            } else {
                Text(approval.subject(store.oxTools))
                    .font(.body.monospaced())
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    }
}

// QuestionFormView answers an AskUserQuestion call one question at a time.
// Options are rows that check when chosen, one at a time unless the question
// takes several. Next waits for an answer to the shown question, and Submit,
// on the last, allows with the answers; Decline denies. On iPhone the buttons
// lead the row, as the permission card's do.
struct QuestionFormView: View {
    let store: Store
    let session: String
    let approval: Approval
    let questions: [Question]

    private var draft: FormDraft { store.draft(session, approval).form }

    private func change(_ edit: (inout FormDraft) -> Void) {
        store.editDraft(session, approval) { edit(&$0.form) }
    }

    private var page: Int { draft.page }
    private var last: Bool { page == questions.count - 1 }

    private func submit() {
        guard let response = draft.response(input: approval.input, questions: questions) else { return }
        store.answer(session, approval, response)
    }

    private func advance() {
        if last { submit() } else if draft.currentAnswered(questions) { change { $0.page = page + 1 } }
    }

    var body: some View {
        let question = questions[page]
        let answer = draft.answers[page]
        ApprovalCard {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    if let header = question.header {
                        Text(header.uppercased()).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                    }
                    Text(question.text).font(.headline)
                }
                LimitedScroll(limit: 300) {
                    VStack(spacing: 2) {
                        ForEach(question.options.indices, id: \.self) { j in
                            let option = question.options[j]
                            let on = answer.labels.contains(option.label)
                            OptionRow(on: on) {
                                change { $0.pick(option.label, on: !on, question: question, at: page) }
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(option.label)
                                    if let description = option.description {
                                        Text(description).font(.callout).foregroundStyle(.secondary)
                                    }
                                    if let preview = option.preview {
                                        MarkdownView(blocks: parseMarkdown(preview)).padding(.top, 4)
                                    }
                                }
                            }
                            .accessibilityIdentifier("option-\(option.label)")
                        }
                        HStack(spacing: 8) {
                            TextField(
                                "Other",
                                text: Binding(
                                    get: { answer.text },
                                    set: { text in change { $0.setText(text, question: question, at: page) } })
                            )
                            .textFieldStyle(.plain)
                            .accessibilityIdentifier("question-other")
                            .onSubmit(advance)
                            Check(on: answer.other) {
                                change { $0.setOther(!answer.other, question: question, at: page) }
                            }
                            .accessibilityLabel("Other")
                        }
                        .optionRow(on: answer.other)
                    }
                }
            }
        } buttons: {
            HStack(spacing: 8) {
#if os(iOS)
                buttons
                Spacer()
                pageCount
#else
                pageCount
                Spacer()
                buttons
#endif
            }
            .disabled(!store.canAnswer(session, approval))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("question-form")
    }

    @ViewBuilder private var pageCount: some View {
        if questions.count > 1 {
            Text("\(page + 1) of \(questions.count)").foregroundStyle(.secondary).monospacedDigit()
        }
    }

    @ViewBuilder private var buttons: some View {
        Button("Decline") { store.deny(session, approval) }
            .controlSize(cardButtonSize)
        if questions.count > 1 {
            Button("Back") { change { $0.page = page - 1 } }
                .controlSize(cardButtonSize)
                .disabled(page == 0)
        }
        Button(last ? "Submit" : "Next", action: advance)
            .controlSize(cardButtonSize)
            .keyboardShortcut(.defaultAction)
            .disabled(last ? !draft.allAnswered(questions) : !draft.currentAnswered(questions))
    }
}

// OptionRow is a choice that checks when chosen, a button highlighted like a
// selected list row.
private struct OptionRow<Label: View>: View {
    let on: Bool
    let toggle: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                label().frame(maxWidth: .infinity, alignment: .leading)
                checkmark(on)
            }
            .optionRow(on: on)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
    }
}

// Check is the Other row's checkmark, a button of its own beside the field.
private struct Check: View {
    let on: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) { checkmark(on).padding(.vertical, 2) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
    }
}

private func checkmark(_ on: Bool) -> some View {
    Image(systemName: "checkmark")
        .font(.body.weight(.semibold))
        .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
}

extension View {
    fileprivate func optionRow(on: Bool) -> some View {
        padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                on ? AnyShapeStyle(.tint.opacity(0.15)) : AnyShapeStyle(.quaternary.opacity(0.5)),
                in: RoundedRectangle(cornerRadius: 8)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8))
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

// cardButtonSize is the size of a card's buttons.
#if os(macOS)
private let cardButtonSize = ControlSize.large
#else
private let cardButtonSize = ControlSize.regular
#endif
