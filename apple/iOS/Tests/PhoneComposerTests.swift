import XCTest

// Sending, stopping a turn, a prompt sent while one works, and the editor's reach.
final class PhoneComposerTests: OxUITestCase {
    func testUsageOpensSubscriptionWindows() throws {
        try launchSession()
        let usage = app.buttons["Usage"]
        expectExists(usage)
        usage.tap()
        expectExists(app.staticTexts["5-hour"])
        XCTAssertTrue(app.staticTexts["Weekly"].exists)
    }

    // A long model name gives way to the share of the context used, and to
    // the controls after it.
    func testContextUsedFitsBesideALongModelName() throws {
        try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        startSession(in: "alpha")
        chooseModel("Long Model Name That No Phone Has Room For")
        XCTAssertFalse(app.element("composer-context").exists, "a draft has used none")
        send("hello")
        let used = app.element("composer-context")
        expect(used, "label == '42% of the context window used'")
        let (model, approvals) = (app.buttons["composer-model"].frame, app.buttons["composer-approvals"].frame)
        XCTAssertLessThanOrEqual(model.maxX, used.frame.minX)
        XCTAssertLessThanOrEqual(used.frame.maxX, approvals.minX)
        XCTAssertLessThanOrEqual(approvals.maxX, app.buttons["Usage"].frame.minX)
        XCTAssertLessThanOrEqual(app.buttons["Usage"].frame.maxX, app.windows.firstMatch.frame.maxX)
        chooseModel("Test Model")
        expectGone(used, "another model has another window")
    }

    // Sending hides the keyboard, so the reply has the screen.
    func testSendingHidesTheKeyboard() throws {
        try launchSession()
        type("quiet")
        expectExists(app.keyboards.firstMatch, "the keyboard shows")
        submit()
        expectGone(app.keyboards.firstMatch, "the keyboard hides")
    }

    func testStopButtonStops() throws {
        try launchSession()
        send("slow")
        expectExists(app.stop)
        expectExists(app.text("Working 1."), "the reply streams")
        app.stop.tap()
        waitForTurn()
        expectExists(app.rows("notice").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }

    // A prompt typed while a turn works steers it, and waits in the
    // transcript until the harness takes it.
    func testAPromptSentWhileWorkingSteers() throws {
        try launchSession()
        send("quiet")
        expectExists(app.stop)
        expectExists(app.text("Working 0."), "the turn's only output arrives")
        type("after that")
        expect(app.action, "label == 'Steer' AND enabled == true")
        app.action.tap()
        let pending = app.rows("pending").firstMatch
        expectExists(pending, "the steering prompt waits")
        XCTAssertTrue(pending.text("after that").exists)
    }

    // The space above and below the text belongs to the editor, so a tap that
    // just misses the text still reaches it.
    func testTheEditorFillsThePromptRow() throws {
        try launchSession()
        let editor = app.prompt.frame
        let attach = app.buttons["Attach Images"].frame
        XCTAssertLessThanOrEqual(editor.minY, attach.minY)
        XCTAssertGreaterThanOrEqual(editor.maxY, attach.maxY)
    }
}
