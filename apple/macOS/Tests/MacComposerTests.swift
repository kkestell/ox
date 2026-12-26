import XCTest

// Stopping a turn from the keyboard.
final class MacComposerTests: UrUITestCase {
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
}
