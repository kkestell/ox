import Foundation
import Testing
@testable import OxKit

private let input: [String: JSONValue] = ["command": .string("ls")]

private func question(_ text: String, multi: Bool = false, _ labels: [String] = ["A", "B"]) -> Question {
    Question(
        text: text, header: nil, options: labels.map { .init(label: $0, description: nil, preview: nil) },
        multiSelect: multi)
}

@Suite struct ApprovalDraftTests {
    @Test func cardAllowsOrDenies() {
        let draft = CardDraft()
        #expect(draft.response(.allow, input: input) == .allow(updatedInput: .object(input)))
        #expect(draft.response(.deny, input: input) == .deny(message: "Denied by user"))
    }

    @Test func denyCarriesANonblankReply() {
        #expect(!CardDraft(reply: "   ").replied)
        #expect(CardDraft(reply: "   ").response(.deny, input: input) == .deny(message: "Denied by user"))
        let draft = CardDraft(reply: " Use rg. ")
        #expect(draft.replied)
        #expect(draft.response(.deny, input: input) == .deny(message: "Use rg."))
    }

    @Test func singleSelectKeepsOneAnswer() {
        let q = question("Q")
        var draft = FormDraft(questions: 1)
        draft.pick("A", on: true, question: q, at: 0)
        draft.pick("B", on: true, question: q, at: 0)
        #expect(draft.answer(of: q, at: 0) == "B")
        draft.setText("mine", question: q, at: 0)
        #expect(draft.answers[0].labels.isEmpty)
        #expect(draft.answer(of: q, at: 0) == "mine")
        draft.pick("A", on: true, question: q, at: 0)
        #expect(!draft.answers[0].other)
        #expect(draft.answer(of: q, at: 0) == "A")
    }

    @Test func multiSelectJoinsInOptionOrderWithOtherLast() {
        let q = question("Q", multi: true, ["A", "B", "C"])
        var draft = FormDraft(questions: 1)
        draft.pick("C", on: true, question: q, at: 0)
        draft.pick("A", on: true, question: q, at: 0)
        draft.setText("extra", question: q, at: 0)
        #expect(draft.answer(of: q, at: 0) == "A, C, extra")
        draft.pick("A", on: false, question: q, at: 0)
        draft.setOther(false, question: q, at: 0)
        #expect(draft.answer(of: q, at: 0) == "C")
    }

    @Test func nextWaitsOnTheShownQuestionAndSubmitOnAll() {
        let qs = [question("One"), question("Two")]
        var draft = FormDraft(questions: 2)
        #expect(!draft.currentAnswered(qs))
        draft.pick("A", on: true, question: qs[0], at: 0)
        #expect(draft.currentAnswered(qs))
        #expect(!draft.allAnswered(qs))
        #expect(draft.response(input: input, questions: qs) == nil)
        draft.page = 1
        #expect(!draft.currentAnswered(qs))
        draft.pick("B", on: true, question: qs[1], at: 1)
        #expect(draft.allAnswered(qs))
    }

    @Test func formAllowsWithAnswersByQuestionText() throws {
        let qs = [question("One"), question("Two", multi: true)]
        var draft = FormDraft(questions: 2)
        draft.pick("B", on: true, question: qs[0], at: 0)
        draft.pick("A", on: true, question: qs[1], at: 1)
        draft.pick("B", on: true, question: qs[1], at: 1)
        let expected: JSONValue = .object([
            "command": .string("ls"), "answers": .object(["One": .string("B"), "Two": .string("A, B")]),
        ])
        #expect(draft.response(input: input, questions: qs) == .allow(updatedInput: expected))
        #expect(FormDraft.decline == .deny(message: "User declined to answer"))
    }

    @Test func oneQuestionFormSubmitsAfterItsAnswer() {
        let qs = [question("Only")]
        var draft = FormDraft(questions: 1)
        #expect(draft.response(input: [:], questions: qs) == nil)
        draft.pick("A", on: true, question: qs[0], at: 0)
        #expect(draft.response(input: [:], questions: qs) != nil)
    }
}
