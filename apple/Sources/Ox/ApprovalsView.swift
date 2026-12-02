import OxKit
import SwiftUI

// PendingView is the session's oldest waiting approval, on a card above the
// composer's box. It is a permission card or, for an AskUserQuestion call, a
// form. Once it is answered or withdrawn, the next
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

// ApprovalCard is the card an approval shows on: its content above its
// buttons. A part of the content that can grow long scrolls in a
// LimitedScroll, so the rest of the card stays in view.
private struct ApprovalCard<Content: View, Buttons: View>: View {
    @ViewBuilder let content: () -> Content
    @ViewBuilder let buttons: () -> Buttons

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding([.horizontal, .top], 16)
            buttons()
                .padding(.top, 12)
                .padding([.horizontal, .bottom], 16)
#if os(iOS)
                .buttonStyle(.glass)
#endif
        }
#if os(macOS)
        .background(.background.secondary, in: shape)
        .overlay(shape.stroke(.separator))
#else
        .glassEffect(.regular, in: shape)
#endif
        .padding(.bottom, cardGap)
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 16)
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

// PermissionCardView asks like a macOS alert: the call, then Deny and Allow,
// with Allow the default button. Text typed in the reply field denies with
// the reply as Claude's message; Return in the field sends it.
struct PermissionCardView: View {
    let store: Store
    let session: String
    let approval: Approval

    private var draft: CardDraft {
        if case .card(let draft) = store.draft(session, approval) { draft } else { CardDraft() }
    }

    var body: some View {
        ApprovalCard {
            VStack(alignment: .leading, spacing: 10) {
                Text("Allow \(approval.label)?").font(.headline)
                call
            }
        } buttons: {
            HStack(spacing: 8) {
                TextField(
                    "Tell Claude what to do instead",
                    text: Binding(
                        get: { draft.reply },
                        set: { store.setDraft(session, approval, .card(CardDraft(reply: $0))) })
                )
                .replyFieldStyle()
                .onSubmit { if draft.replied { store.deny(session, approval) } }
                Button("Deny") { store.deny(session, approval) }
                    .controlSize(cardButtonSize)
                Button("Allow") { store.allow(session, approval) }
                    .controlSize(cardButtonSize)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!store.canAllow(session, approval))
            }
            .disabled(!store.canAnswer(session, approval))
        }
    }

    // call is the tool call's subject, with a shell call's whole command
    // beneath a subject that is not the command. A long command scrolls.
    private var call: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let command = approval.command {
                Text(approval.subject)
                LimitedScroll(limit: 160) {
                    Text(command)
                        .font(.callout.monospaced())
                        .foregroundStyle(.secondary)
                }
            } else {
                Text(approval.subject)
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
// on the last, allows with the answers; Decline denies.
struct QuestionFormView: View {
    let store: Store
    let session: String
    let approval: Approval
    let questions: [Question]

    private var draft: FormDraft {
        if case .form(let draft) = store.draft(session, approval) { draft } else { FormDraft(questions: questions.count) }
    }

    private func change(_ edit: (inout FormDraft) -> Void) {
        var next = draft
        edit(&next)
        store.setDraft(session, approval, .form(next))
    }

    private var page: Int { min(draft.page, questions.count - 1) }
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
                        }
                        HStack(spacing: 8) {
                            TextField(
                                "Other",
                                text: Binding(
                                    get: { answer.text },
                                    set: { text in change { $0.setText(text, question: question, at: page) } })
                            )
                            .textFieldStyle(.plain)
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
                if questions.count > 1 {
                    Text("\(page + 1) of \(questions.count)").foregroundStyle(.secondary).monospacedDigit()
                }
                Spacer()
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
            .disabled(!store.canAnswer(session, approval))
        }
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

private extension View {
    // replyFieldStyle draws a one-line reply field as the platform draws a
    // text field: bordered on the Mac, a filled capsule on iPhone.
    @ViewBuilder func replyFieldStyle() -> some View {
#if os(macOS)
        textFieldStyle(.roundedBorder)
#else
        textFieldStyle(.plain)
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(.fill.tertiary, in: Capsule())
#endif
    }
}

// cardButtonSize is the size of a card's buttons, and cardGap the space
// between the card and the composer's box under it.
#if os(macOS)
private let cardButtonSize = ControlSize.large
private let cardGap: CGFloat = 8
#else
private let cardButtonSize = ControlSize.regular
private let cardGap: CGFloat = 16
#endif
