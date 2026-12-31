import XCTest

// Following the transcript's newest output, scrolling away from it, and
// returning to it.
final class TranscriptTests: OxUITestCase {
    func testCopiesWholeReplyAsMarkdown() throws {
        let prompt = "**First**\n\nSecond paragraph."
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: prompt)]), selecting: 0)
        let paragraph = app.staticTexts["Second paragraph."]
        expectExists(paragraph)
        choose("Copy as Markdown", fromMenuOf: paragraph)
        activate(app.prompt)
#if os(macOS)
        app.typeKey("v", modifierFlags: .command)
#else
        choose("Paste", fromMenuOf: app.prompt)
#endif
        expect(app.prompt, "value == %@", "You said: " + prompt)
    }

    // A transcript that fits the view follows the output that outgrows it.
    func testFollowsOutputThatOutgrowsTheView() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]), selecting: 0)
        expectExists(app.text("You said: Hello."))
        send("mixed 4")
        expectExists(app.staticTexts["Short 12."], "the reply streams", timeout: 30)
        expectAtNewest()
        waitForTurn()
        expectExists(app.staticTexts["Heading 15"])
        expectAtNewest()
    }

    func testJumpsBackToTheBottom() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        let last = app.staticTexts["Line 80."]
        expectExists(last, "the transcript opens at its bottom")
        expectAtNewest()
        scrollUp()
        XCTAssertFalse(last.isHittable)
        let jump = app.buttons["Scroll to Bottom"]
        activate(jump)
        expectGone(jump)
        eventually("the last line is back in view") { last.isHittable }
        expectAtNewest()
    }

    // A transcript longer than its window lays out its newest rows. Scrolling
    // up brings in the earlier ones, and following again lays out the newest
    // rows alone. WindowTests covers the rows in view holding their place.
    func testScrollingUpBringsInEarlierRows() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long 220")]), selecting: 0)
        let last = app.staticTexts["Line 220."]
        expectExists(last, "the transcript opens at its bottom")
        expectAtNewest()
        let first = app.staticTexts["Line 1."]
        XCTAssertFalse(first.exists, "the earliest rows are not laid out")
        scrollUp()
        for _ in 0..<40 where !first.exists {
            scrollTranscript()
        }
        expectExists(first, "scrolling up lays out the earliest rows")
        let jump = app.buttons["Scroll to Bottom"]
        activate(jump)
        expectGone(jump)
        expectAtNewest()
        expectGone(first, "following again lays out the newest rows alone")
    }

    // oxd sends a session's newest 100 entries, and scrolling up reads those
    // before them.
    func testScrollingUpReadsEarlierEntries() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "items 150")]), selecting: 0)
        expectExists(app.staticTexts["Item 150."], "the transcript opens at its bottom")
        let first = app.staticTexts["Item 1."]
        for _ in 0..<40 where !first.exists {
            scrollTranscript()
        }
        expectExists(first, "scrolling up reads the earliest entries")
    }

    // The running session streams for the whole test. On the iPhone, over a
    // connection that delays each chunk 150 ms each way. Scrolled partway,
    // content lies under both the toolbar and the composer.
    func testOpensARunningSessionAtItsNewestOutput() throws {
        try launchRunning()
        let jump = app.buttons["Scroll to Bottom"]
        for check in 0..<5 {
            expectAtNewest()
            if check < 4 { RunLoop.current.run(until: .now.addingTimeInterval(1.75)) }
        }
        scrollUp(partway: true)
        let line = lineInView()
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        XCTAssertTrue(line.isHittable, "the view holds still as output streams below")
        XCTAssertTrue(jump.exists, "the view stays scrolled up")
        activate(jump)
        expectGone(jump)
        expectAtNewest()
#if os(iOS)
        // Tap the status-bar clock, away from the Dynamic Island. Each tap goes
        // to the first row laid out, which brings in earlier ones.
        let clock = app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0)).withOffset(CGVector(dx: 0, dy: 30))
        clock.tap()
        expectExists(jump, "the status-bar tap offers the way back")
        let first = app.staticTexts["Line 1."]
        eventually("tapping again reaches the first row", timeout: 30) {
            if first.isHittable { return true }
            clock.tap()
            return false
        }
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        XCTAssertTrue(first.isHittable, "the view holds still at the top as output streams below")
        activate(jump)
        expectGone(jump)
        expectAtNewest()
#endif
        expectExists(app.stop)
    }

    func testKeepsItsPlaceAcrossAReconnect() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("shell Print greeting: echo hi")
        expectExists(app.buttons["Allow"], timeout: 20)
        activate(app.buttons["Allow"])
        waitForTurn()
        let call = app.buttons["Done, Print greeting"]
        activate(call)
        expect(call, "value == 'Expanded'")
        // With a draft, Send is enabled only while the transcript is live, and
        // it stays in the composer scrolled up.
        type("draft")
        scrollUp()
        try fixture.stopDaemon()
        let banner = app.staticTexts["Connecting…"]
        expectExists(banner)
        expect(app.action, "enabled == false")
        try fixture.startDaemon()
        expectGone(banner, timeout: 20)
        expect(app.action, "enabled == true")
        let jump = app.buttons["Scroll to Bottom"]
        XCTAssertTrue(jump.exists, "the view stays scrolled up")
        XCTAssertFalse(app.staticTexts["Line 80."].isHittable)
        activate(jump)
        expectGone(jump)
        // The opened row stays open.
        expect(call, "value == 'Expanded'")
    }

    func testSendingReturnsToTheBottom() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        scrollUp()
        send("back down")
        expectGone(app.buttons["Scroll to Bottom"], "sending returns to the bottom")
        let reply = app.text("You said: back down")
        expectExists(reply, timeout: 20)
        eventually("the reply is in view") { reply.isHittable }
    }

    func testAnsweringReturnsToTheBottom() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("shell Print greeting: echo hi")
        expectExists(app.element("permission-request"), timeout: 20)
        scrollUp()
        activate(app.buttons["Deny"])
        expectGone(app.buttons["Scroll to Bottom"], "answering returns to the bottom")
    }

    func testOpeningACallInAShortTranscriptKeepsFollowing() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell Print greeting: echo hi")]), selecting: 0)
        expectExists(app.buttons["Allow"], timeout: 20)
        activate(app.buttons["Allow"])
        waitForTurn()
        let call = app.buttons["Done, Print greeting"]
        activate(call)
        expect(call, "value == 'Expanded'")
        XCTAssertFalse(app.buttons["Scroll to Bottom"].waitForExistence(timeout: 2),
                       "nothing lies below, so no way back shows")
    }
}
