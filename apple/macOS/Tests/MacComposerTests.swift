import XCTest

// Stopping a turn and picking a model from the keyboard.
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
        app.typeText("deep")
        app.typeKey(.return, modifierFlags: [])
        expect(button, "label CONTAINS 'Deep Model'")
        // A click picks the match a search has highlighted already.
        app.typeKey("a", modifierFlags: .command)
        app.typeText("test")
        activate(app.buttons["Test Model"].firstMatch)
        expect(button, "label CONTAINS 'Test Model'")
    }
}
