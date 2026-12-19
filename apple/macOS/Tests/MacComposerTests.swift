import XCTest

// Stopping a turn from the keyboard.
final class MacComposerTests: OxUITestCase {
    func testEscapeStops() throws {
        try launchSession()
        send("slow")
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        app.typeKey(.escape, modifierFlags: [])
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }
}
