import OxKit
import SwiftUI

// PendingView is the approvals waiting on an answer, on a card tucked beneath
// the composer's box, as the web client shows them. Each is a permission card
// or, for an AskUserQuestion call, a form. A tall card scrolls.
struct PendingView: View {
    let store: Store
    let session: String
    let approvals: [Approval]
    // height is the list's height, which the card takes up to its limit.
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            list.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, 360))
        .background(.background.secondary, in: shape)
        .overlay(shape.stroke(.separator))
        .padding(.horizontal, 12)
        .padding(.bottom, -14)
    }

    private var shape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: 12, topTrailingRadius: 12)
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(approvals) { approval in
                if let questions = approval.questions {
                    QuestionFormView(store: store, session: session, approval: approval, questions: questions)
                } else {
                    PermissionCardView(store: store, session: session, approval: approval)
                }
            }
        }
        .padding(16)
        .padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// PermissionCardView asks like a macOS alert: the call, then Deny and Allow,
// with Allow the default button. Text typed in the reply field denies with
// the reply as Claude's message; Return in the field sends it.
struct PermissionCardView: View {
    let store: Store
    let session: String
    let approval: Approval
    @State private var expanded = false

    private var draft: CardDraft {
        if case .card(let draft) = store.draft(session, approval) { draft } else { CardDraft() }
    }

    private func send(_ choice: CardDraft.Choice) {
        store.answer(session, approval, draft.response(choice, input: approval.input))
    }

    var body: some View {
        let enabled = store.canAnswer(session, approval)
        VStack(alignment: .leading, spacing: 10) {
            Text("Allow \(approval.label)?").font(.headline)
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    expanded.toggle()
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(approval.subject)
                            .font(.body.monospaced())
                            .lineLimit(expanded ? nil : 3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.down")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(10)
                if expanded {
                    Divider()
                    Text(approval.inputJSON)
                        .font(.callout.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                }
            }
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
            HStack(spacing: 8) {
                TextField(
                    "Tell Claude what to do instead",
                    text: Binding(
                        get: { draft.reply },
                        set: { store.setDraft(session, approval, .card(CardDraft(reply: $0))) })
                )
                .textFieldStyle(.roundedBorder)
                .onSubmit { if draft.replied { send(.deny) } }
                Button("Deny") { send(.deny) }
                    .controlSize(.large)
                Button("Allow") { send(.allow) }
                    .controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .disabled(draft.replied)
            }
            .disabled(!enabled)
        }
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
        let enabled = store.canAnswer(session, approval)
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                if let header = question.header {
                    Text(header.uppercased()).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                }
                Text(question.text).font(.headline)
            }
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
            HStack(spacing: 8) {
                if questions.count > 1 {
                    Text("\(page + 1) of \(questions.count)").foregroundStyle(.secondary).monospacedDigit()
                }
                Spacer()
                Button("Decline") { store.answer(session, approval, FormDraft.decline) }
                    .controlSize(.large)
                if questions.count > 1 {
                    Button("Back") { change { $0.page = page - 1 } }
                        .controlSize(.large)
                        .disabled(page == 0)
                }
                Button(last ? "Submit" : "Next", action: advance)
                    .controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .disabled(last ? !draft.allAnswered(questions) : !draft.currentAnswered(questions))
            }
            .disabled(!enabled)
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
