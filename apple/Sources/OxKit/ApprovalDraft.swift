import Foundation

// QuestionAnswer is what the user picked for one question: option labels, and
// Other with its text.
public struct QuestionAnswer: Sendable, Equatable {
    public var labels: [String] = []
    public var other = false
    public var text = ""
}

// FormDraft is the unsent answers to an AskUserQuestion form, and the question
// shown.
public struct FormDraft: Sendable, Equatable {
    public var page = 0
    public var answers: [QuestionAnswer]

    public init(questions: Int) {
        answers = Array(repeating: QuestionAnswer(), count: questions)
    }

    // answer is the answer to a question, or "" when it is unanswered.
    public func answer(of question: Question, at index: Int) -> String {
        let a = answers[index]
        let typed = a.other ? a.text.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        if !question.multiSelect { return typed.isEmpty ? (a.labels.first ?? "") : typed }
        let chosen = question.options.map(\.label).filter { a.labels.contains($0) }
        return (typed.isEmpty ? chosen : chosen + [typed]).joined(separator: ", ")
    }

    public func currentAnswered(_ questions: [Question]) -> Bool {
        !answer(of: questions[page], at: page).isEmpty
    }

    public func allAnswered(_ questions: [Question]) -> Bool {
        questions.indices.allSatisfy { !answer(of: questions[$0], at: $0).isEmpty }
    }

    // pick sets an option on or off. A single-select question keeps one
    // answer: an option or Other.
    public mutating func pick(_ label: String, on: Bool, question: Question, at index: Int) {
        if !question.multiSelect {
            answers[index].labels = [label]
            answers[index].other = false
        } else if on {
            if !answers[index].labels.contains(label) { answers[index].labels.append(label) }
        } else {
            answers[index].labels.removeAll { $0 == label }
        }
    }

    public mutating func setOther(_ on: Bool, question: Question, at index: Int) {
        answers[index].other = on
        if !question.multiSelect { answers[index].labels = [] }
    }

    // setText types the Other text, which chooses Other.
    public mutating func setText(_ text: String, question: Question, at index: Int) {
        answers[index].text = text
        setOther(true, question: question, at: index)
    }

    // response allows with the original input plus the answers by question
    // text, or is nil until every question is answered.
    public func response(input: [String: JSONValue], questions: [Question]) -> ApprovalResponse? {
        guard allAnswered(questions) else { return nil }
        var result: [String: JSONValue] = [:]
        for (i, q) in questions.enumerated() { result[q.text] = .string(answer(of: q, at: i)) }
        var updated = input
        updated["answers"] = .object(result)
        return .allow(updatedInput: .object(updated))
    }

    public static let decline = ApprovalResponse.deny(message: "User declined to answer")
}

// ApprovalDraft is an approval's unsent answer: the reply typed on a
// permission card, or a form's answers. Deny with a reply sends the reply as
// the message the model reads.
public struct ApprovalDraft: Sendable, Equatable {
    public var reply: String
    public var form: FormDraft

    public init(reply: String = "", form: FormDraft = FormDraft(questions: 0)) {
        self.reply = reply
        self.form = form
    }

    init(for approval: Approval) {
        self.init(form: FormDraft(questions: approval.questions?.count ?? 0))
    }

    // replied is whether the reply holds more than whitespace.
    public var replied: Bool { !trimmed.isEmpty }

    // denial denies with the reply, or with a stock message when none is typed.
    public var denial: ApprovalResponse { .deny(message: replied ? trimmed : "Denied by user") }

    private var trimmed: String { reply.trimmingCharacters(in: .whitespacesAndNewlines) }
}
