import XCTest

// The transcript: replies, reasoning, tool calls, failures, messages between
// sessions, and following new output.
final class TranscriptTests: OxUITestCase {
    func testShowsTheConversationUnderTheSessionsTitle() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "hello there friend")]), selecting: 0)
        expectTitle("Titled hello there friend")
        expectExists(app.rows("input").firstMatch.text("hello there friend"))
        XCTAssertTrue(app.rows("reply").firstMatch.text("You said: hello there friend").exists)
    }

    func testRendersMarkdown() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "markdown")]), selecting: 0)
        expectExists(app.staticTexts["Heading"])
        XCTAssertTrue(app.text("first item").exists)
        XCTAssertTrue(app.text("second item").exists)
        XCTAssertTrue(app.text("code block").exists)
        XCTAssertFalse(app.text("# Heading").exists, "the heading's marker is not shown")
        XCTAssertFalse(app.text("```").exists, "the code fence is not shown")
    }

    func testReasoningOpensOnATap() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("reason deeply")
        let reasoning = app.buttons["Reasoning"]
        expectExists(reasoning)
        waitForTurn()
        expectAtNewest()
        XCTAssertEqual(reasoning.value as? String, "Collapsed")
        XCTAssertFalse(app.text("Thinking about deeply.").exists, "reasoning starts closed")
        let top = reasoning.frame.minY
        reasoning.tap()
        expect(reasoning, "value == 'Expanded'")
        expectExists(app.text("Thinking about deeply."))
        XCTAssertEqual(reasoning.frame.minY, top, accuracy: 1, "the header stays in place as the row opens")
        reasoning.tap()
        expect(reasoning, "value == 'Collapsed'")
        expectGone(app.text("Thinking about deeply."))
    }

    func testShellCallOpensOnATap() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell echo approved-output")]), selecting: 0)
        expectExists(app.element("permission-request"))
        app.buttons["Allow"].tap()
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
        let call = app.rows("tool").firstMatch.buttons.firstMatch
        let output = app.shellOutput
        expectExists(call)
        XCTAssertEqual(call.value as? String, "Collapsed")
        XCTAssertFalse(output.exists, "the output starts hidden")
        call.tap()
        expect(call, "value == 'Expanded'")
        expectExists(output, "opening shows the output")
        call.tap()
        expect(call, "value == 'Collapsed'")
        expectGone(output)
    }

    func testOpeningReasoningInAShortTranscriptKeepsFollowing() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "reason deeply")]), selecting: 0)
        let reasoning = app.buttons["Reasoning"]
        expectExists(reasoning)
        reasoning.tap()
        expectExists(app.text("Thinking about deeply."))
        XCTAssertFalse(app.buttons["Scroll to Bottom"].waitForExistence(timeout: 2),
                       "nothing lies below, so no way back shows")
    }

    func testAFailedTurnShowsItsError() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "fail")]), selecting: 0)
        let error = app.rows("error").firstMatch
        expectExists(error)
        XCTAssertTrue(error.text("stand-in refused the request").exists, "the error says why")
    }

    func testShowsOutputFromAnotherClient() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "first one here")]), selecting: 0)
        expectExists(app.text("You said: first one here"))
        try fixture.call("session/send", ["session_id": fixture.sessions[0].id, "text": "from elsewhere"])
        expectExists(app.text("You said: from elsewhere"), "the transcript follows updates")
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
        jump.tap()
        expectGone(jump)
        eventually("the last line is back in view") { last.isHittable }
        expectAtNewest()
    }

    func testScrolledUpTheComposerIsOneRowUntilThePromptIsTapped() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        settingsShow("Test Model")
        scrollUp()
        expectGone(app.buttons["composer-settings"], "scrolled up, the composer leaves out its settings")
        expectGone(app.buttons["attach"], "scrolled up, the composer leaves out the attach button")
        app.prompt.tap()
        expectGone(app.buttons["Scroll to Bottom"], "tapping the prompt returns to the bottom")
        settingsShow("Test Model", "at the bottom, the composer shows its settings again")
        expectExists(app.buttons["attach"])
    }

    // A transcript longer than its window lays out its newest rows.
    // Scrolling up brings in the earlier ones above the rows in view, which
    // stay in place, and following again lays out the newest rows alone.
    func testScrollingUpBringsInEarlierRows() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long 220")]), selecting: 0)
        expectExists(app.staticTexts["Line 220."], "the transcript opens at its bottom")
        expectAtNewest()
        let first = app.staticTexts["Line 1."]
        XCTAssertFalse(first.exists, "the earliest rows are not laid out")
        let transcript = app.scrollViews.containing(.any, identifier: "row-reply").firstMatch
        try scrollUpInSteps(transcript, until: first) {
            // A slow drag that holds before it lifts scrolls by its length.
            let from = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
            let to = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
            from.press(forDuration: 0.1, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)
        }
        let jump = app.buttons["Scroll to Bottom"]
        jump.tap()
        expectGone(jump)
        expectAtNewest()
        expectGone(first, "following again lays out the newest rows alone")
    }

    // The running session streams for the whole test, over a connection
    // that delays each chunk 150 ms each way.
    func testOpensARunningSessionAtItsNewestOutput() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]))
        let running = fixture.sessions[0].id
        try fixture.call("session/send", ["session_id": running, "text": "slow"])
        app.session(running).tap()
        expectExists(app.text("Working 0."), "the running session shows its output")
        for check in 0..<5 {
            expectAtNewest()
            if check == 0 { attach("Opened") }
            if check < 4 { RunLoop.current.run(until: .now.addingTimeInterval(1.75)) }
        }
        scrollUp()
        attach("Scrolled up")
        let (text, top) = try midScreenText()
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        let moved = try XCTUnwrap(texts(try app.snapshot()).first { $0.label == text }, "\(text) stays laid out")
        XCTAssertEqual(moved.frame.minY, top, accuracy: 1, "the view holds still as output streams below")
        let jump = app.buttons["Scroll to Bottom"]
        jump.tap()
        expectGone(jump)
        expectAtNewest()
        // A tap on the status bar scrolls to the top.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 10)).tap()
        expectExists(jump, "the status-bar tap offers the way back")
        attach("Status bar tapped")
        let (topText, topY) = try midScreenText()
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        let held = try XCTUnwrap(texts(try app.snapshot()).first { $0.label == topText }, "\(topText) stays laid out")
        XCTAssertEqual(held.frame.minY, topY, accuracy: 1, "the view holds still at the top as output streams below")
        jump.tap()
        expectGone(jump)
        expectAtNewest()
    }

    // Output that arrives while Ox is in the background, with its connection
    // closed, shows when it returns: the reloaded transcript rests at its
    // newest row.
    func testReturnsFromTheBackgroundAtTheNewestOutput() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        let id = fixture.sessions[0].id
        expectExists(app.staticTexts["Line 80."])
        XCUIDevice.shared.press(.home)
        try fixture.call("session/send", ["session_id": id, "text": "mixed 4"])
        eventually("the turn ends", timeout: 60) { (try? fixture.listing()[id]?["state"] as? String) == "idle" }
        app.activate()
        expectExists(app.staticTexts["Heading 15"], "the newest output is laid out")
        expectAtNewest()
    }

    func testKeepsItsPlaceAcrossFiles() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]))
        let running = fixture.sessions[0].id
        try fixture.call("session/send", ["session_id": running, "text": "slow"])
        app.session(running).tap()
        expectExists(app.text("Working 0."))
        scrollUp()
        let (text, top) = try midScreenText()
        app.buttons["Files"].tap()
        expectGone(app.prompt)
        back()
        expectExists(app.prompt)
        RunLoop.current.run(until: .now.addingTimeInterval(2))
        let snapshot = try app.snapshot()
        let kept = try XCTUnwrap(texts(snapshot).first { $0.label == text }, "\(text) stays laid out")
        XCTAssertEqual(kept.frame.minY, top, accuracy: 1, "the view keeps its place across Files")
        XCTAssertTrue(elements(snapshot).contains { $0.elementType == .button && $0.label == "Scroll to Bottom" },
                      "the way back still shows")
    }

    func testKeepsItsPlaceAcrossAReconnect() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("reason deeply")
        let reasoning = app.buttons["Reasoning"]
        expectExists(reasoning)
        waitForTurn()
        reasoning.tap()
        expect(reasoning, "value == 'Expanded'")
        // With a draft, Send is enabled only while the transcript is live, and
        // it stays in the composer scrolled up.
        type("draft")
        scrollUp()
        try fixture.stopDaemon()
        let banner = app.staticTexts["Reconnecting to oxd…"]
        expectExists(banner)
        expect(app.action, "enabled == false")
        try fixture.startDaemon()
        expectGone(banner, timeout: 20)
        expect(app.action, "enabled == true")
        let jump = app.buttons["Scroll to Bottom"]
        XCTAssertTrue(jump.exists, "the view stays scrolled up")
        XCTAssertFalse(app.staticTexts["Line 80."].isHittable)
        jump.tap()
        expectGone(jump)
        // The opened row stays open.
        expect(reasoning, "value == 'Expanded'")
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
        send("shell echo hi")
        expectExists(app.element("permission-request"), timeout: 20)
        scrollUp()
        app.buttons["Deny"].tap()
        expectGone(app.buttons["Scroll to Bottom"], "answering returns to the bottom")
    }

    func testMessagesBetweenSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Receiver")]))
        let sender = fixture.sessions[0]
        let receiver = app.session(labeled: "Receiver")
        expectExists(receiver, "the sender's child shows", timeout: 20)
        let receiverID = String(receiver.identifier.dropFirst("session-".count))
        app.session(sender.id).tap()
        expectExists(app.text("From Receiver"), "the child's first turn ends", timeout: 20)
        send("message \(receiverID) ping across")
        let sent = app.rows("sent-message").firstMatch
        expectExists(sent, "the sender shows the message it sent")
        XCTAssertTrue(sent.text("To Receiver").exists)
        XCTAssertTrue(sent.text("ping across").exists)
        back()
        receiver.tap()
        expectExists(app.text("From \(sender.label)"), "the receiver shows who sent it")
        expectExists(app.text("ping across"), "the receiver shows the message")
    }

    func testAChildReportsToItsParent() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Helper")]), selecting: 0)
        expectExists(app.rows("tool").firstMatch, "the parent shows its create_session call")
        expectExists(app.text("From Helper"), "the child's final reply reaches the parent", timeout: 20)
    }

    // scrollUp swipes the transcript down, which scrolls it up, and checks
    // that it offers the way back to its bottom.
    private func scrollUp() {
        app.scrollViews.containing(.any, identifier: "row-reply").firstMatch.swipeDown()
        expectExists(app.buttons["Scroll to Bottom"], "scrolling up offers the way back")
    }

    // expectAtNewest waits until the transcript rests at its newest row: no
    // Scroll to Bottom button shows, and the lowest row ends at most 48
    // points above the prompt. The resting gap is about 32 points, and a view
    // past the end leaves about 50 more. Each measurement comes from one
    // snapshot, so rows that move while it is taken cannot skew it.
    private func expectAtNewest(file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date.now.addingTimeInterval(10)
        var reading = "no snapshot"
        while true {
            if let all = try? elements(app.snapshot()),
               let prompt = all.first(where: { $0.identifier == "prompt" }),
               let bottom = all.filter({ $0.identifier.hasPrefix("row-") }).map(\.frame.maxY).max() {
                let jump = all.contains { $0.elementType == .button && $0.label == "Scroll to Bottom" }
                let gap = prompt.frame.minY - bottom
                if !jump && gap >= 0 && gap <= 48 { return }
                reading = "button \(jump), \(gap) points above the prompt"
            }
            guard Date.now < deadline else {
                return XCTFail("the transcript rests at its newest row: \(reading)", file: file, line: line)
            }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    // midScreenText returns the label and top of the text whose top lies
    // nearest the middle of the screen. The stand-in streams numbered
    // paragraphs, so one always lies there.
    private func midScreenText() throws -> (String, CGFloat) {
        let snapshot = try app.snapshot()
        let screen = snapshot.frame
        let nearest = try XCTUnwrap(texts(snapshot).filter { !$0.label.isEmpty }.min {
            abs($0.frame.minY - screen.midY) < abs($1.frame.minY - screen.midY)
        }, "the transcript shows texts")
        XCTAssertLessThan(abs(nearest.frame.minY - screen.midY), screen.height / 4, "a text lies mid-screen")
        return (nearest.label, nearest.frame.minY)
    }

    // texts is the transcript's texts in snapshot.
    private func texts(_ snapshot: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        let rows = elements(snapshot).filter { $0.identifier.hasPrefix("row-") }
        return rows.flatMap(elements).filter { $0.elementType == .staticText }
    }
}
