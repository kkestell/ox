import XCTest

// Stopping a turn, queuing a prompt and picking a model from the keyboard.
final class MacComposerTests: OxUITestCase {
    func testEscapeStops() throws {
        try launchSession()
        send("slow")
        expectExists(app.stop)
        expectExists(app.text("Working 1."), "the reply streams")
        app.typeKey(.escape, modifierFlags: [])
        waitForTurn()
        expectExists(app.rows("notice").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }

    func testCommandReturnQueuesWhileACallWaits() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell Print approved output: echo approved-output")]), selecting: 0)
        let card = app.element("permission-request")
        expectExists(card)
        type("Then run tests")
        app.typeKey(.return, modifierFlags: .command)
        expectExists(app.buttons["Remove queued prompt 1"])
        expect(app.prompt, "value == ''")
        XCTAssertTrue(card.exists, "the call still waits")
    }

    // Send takes an accent still waiting for its letter, and the prompt doesn't
    // come back with the next key.
    func testSendTakesAnUnfinishedAccent() throws {
        try launchSession()
        type("caf")
        app.typeKey("e", modifierFlags: .option)
        activate(app.action)
        expectExists(app.text("You said: caf´"))
        expect(app.prompt, "value == ''")
        type("x")
        expect(app.prompt, "value == 'x'")
    }

    // The picker's search has the keyboard from the start. Return picks what
    // is highlighted, which starts on the current model.
    func testModelPickerTakesTheKeyboard() throws {
        try launchSession()
        let button = app.buttons["composer-model"]
        expect(button, "label CONTAINS 'Test Model'")
        activate(button)
        expectExists(app.textFields["Search models"])
        app.typeKey(.downArrow, modifierFlags: [])
        app.typeKey(.return, modifierFlags: [])
        expect(button, "label CONTAINS 'Other Model'")
        app.typeKey(.escape, modifierFlags: [])
        expectGone(app.textFields["Search models"])
        activate(button)
        expectExists(app.textFields["Search models"])
        app.typeKey(.downArrow, modifierFlags: [])
        app.typeKey(.return, modifierFlags: [])
        expect(button, "label CONTAINS 'Deep Model'")
        app.typeText("other")
        app.typeKey(.return, modifierFlags: [])
        expect(button, "label CONTAINS 'Other Model'")
        // A click picks the match a search has highlighted already.
        app.typeKey("a", modifierFlags: .command)
        app.typeText("test")
        activate(app.buttons["Test Model"].firstMatch)
        expect(button, "label CONTAINS 'Test Model'")
        // Up from the first model goes around to the last, which scrolls into view.
        app.typeKey("a", modifierFlags: .command)
        app.typeKey(.delete, modifierFlags: [])
        app.typeKey(.upArrow, modifierFlags: [])
        expect(app.buttons["Spare Model 12"].firstMatch, "isHittable == true")
    }
}
