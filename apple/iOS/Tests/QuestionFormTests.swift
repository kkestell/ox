import XCTest

// The question form an AskUserQuestion call shows in the composer: its
// options, the Other field, its pages, and the answers it sends.
final class QuestionFormTests: OxUITestCase {
    func testChosenOptionsAreTheAnswers() throws {
        try launchAsking([colorQuestion, sizesQuestion])
        let form = app.element("question-form")
        expectExists(form.text("Which color?"))
        expectExists(form.text("1 of 2"))
        XCTAssertFalse(form.buttons["Next"].isEnabled, "Next waits for an answer")
        app.option("Red").tap()
        app.option("Blue").tap()
        form.buttons["Next"].tap()
        expectExists(form.text("Which sizes?"))
        XCTAssertFalse(form.buttons["Submit"].isEnabled, "Submit waits for an answer")
        app.option("Small").tap()
        app.option("Large").tap()
        form.buttons["Back"].tap()
        expectExists(form.text("Which color?"))
        form.buttons["Next"].tap()
        expectExists(form.text("Which sizes?"))
        form.buttons["Submit"].tap()
        expectGone(form)
        let response = try approvalResponse()
        XCTAssertEqual(response["behavior"] as? String, "allow")
        let answers = (response["updatedInput"] as? [String: Any])?["answers"] as? [String: String]
        XCTAssertEqual(answers, ["Which color?": "Blue", "Which sizes?": "Small, Large"])
    }

    func testReturnInOtherSubmitsItsText() throws {
        try launchAsking([colorQuestion])
        let form = app.element("question-form")
        expectExists(form)
        let other = app.textFields["question-other"]
        other.tap()
        other.typeText("Green")
        expect(other, "value == 'Green'")
        other.typeText("\n")
        expectGone(form)
        let response = try approvalResponse()
        let answers = (response["updatedInput"] as? [String: Any])?["answers"] as? [String: String]
        XCTAssertEqual(answers, ["Which color?": "Green"])
    }

    func testDeclineDenies() throws {
        try launchAsking([colorQuestion])
        let form = app.element("question-form")
        expectExists(form)
        form.buttons["Decline"].tap()
        expectGone(form)
        let response = try approvalResponse()
        XCTAssertEqual(response["behavior"] as? String, "deny")
        XCTAssertEqual(response["message"] as? String, "User declined to answer")
    }
}
