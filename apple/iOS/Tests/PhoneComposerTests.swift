import XCTest

// Sending, stopping a turn, and a prompt sent while one works.
final class PhoneComposerTests: OxUITestCase {
    func testUsageRingOpensSubscriptionWindows() throws {
        try launchSession()
        let ring = app.buttons["Context and usage"]
        expectExists(ring)
        ring.tap()
        expectExists(app.staticTexts["5-hour"])
        XCTAssertTrue(app.staticTexts["Weekly"].exists)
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
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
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
}
