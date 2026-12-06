import XCTest

// Stopping a turn, and a prompt sent while one works.
final class PhoneComposerTests: OxUITestCase {
    func testStopButtonStops() throws {
        try launchSession()
        send("slow")
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        app.action.tap()
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }

    // A context menu opens once Ox is idle, which it is while a turn works
    // without output.
    func testAPromptSentWhileWorkingIsPending() throws {
        try launchSession()
        send("quiet")
        expect(app.action, "label == 'Stop' AND enabled == true")
        expectExists(app.text("Working 0."), "the turn's only output arrives")
        send("after that")
        let pending = app.rows("pending").firstMatch
        expectExists(pending, "the waiting prompt shows")
        XCTAssertTrue(pending.text("after that").exists)
        expect(app.action, "label == 'Stop' AND enabled == true")
        type("more")
        XCTAssertFalse(app.action.isEnabled, "Send waits while a prompt is pending")
        contextMenu(app.action, "Stop")
        expectExists(app.rows("error").firstMatch.text("Interrupted"), "the transcript shows the stop")
        expectGone(pending, "Stop drops the pending prompt")
        // The dropped prompt returns ahead of the text typed since.
        expect(app.prompt, "value == 'after that\\nmore'")
    }
}
