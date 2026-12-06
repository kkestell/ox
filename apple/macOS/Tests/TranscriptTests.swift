import XCTest

// The transcript: replies, reasoning, tool calls, failures, messages between
// sessions, and following new output.
final class TranscriptTests: OxUITestCase {
    func testShowsTheConversationUnderTheSessionsTitle() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "hello there friend")]), selecting: 0)
        expect(app.window, "title == 'Titled hello there friend'")
        XCTAssertTrue(app.rows("input").firstMatch.text("hello there friend").waitForExistence(timeout: 10))
        XCTAssertTrue(app.rows("reply").firstMatch.text("You said: hello there friend").exists)
    }

    func testRendersMarkdown() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "markdown")]), selecting: 0)
        let heading = app.staticTexts["Heading"]
        expectExists(heading)
        XCTAssertTrue(app.text("first item").exists)
        XCTAssertTrue(app.text("second item").exists)
        XCTAssertTrue(app.text("code block").exists)
        XCTAssertFalse(app.text("# Heading").exists, "the heading's marker is not shown")
        XCTAssertFalse(app.text("```").exists, "the code fence is not shown")
    }

    func testReasoningOpensOnAClick() throws {
        let fixture = try launch(Spec(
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
        reasoning.click()
        expect(reasoning, "value == 'Expanded'")
        expectExists(app.text("Thinking about deeply."))
        XCTAssertEqual(reasoning.frame.minY, top, accuracy: 1, "the header stays in place as the row opens")
        reasoning.click()
        expectGone(app.text("Thinking about deeply."))
    }

    func testShellCallOpensOnAClick() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell echo approved-output")]), selecting: 0)
        expectExists(app.element("permission-request"))
        app.buttons["Allow"].click()
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
        let call = app.rows("tool").firstMatch.buttons.firstMatch
        let output = app.shellOutput
        expectExists(call)
        XCTAssertEqual(call.value as? String, "Collapsed")
        XCTAssertFalse(output.exists, "the output starts hidden")
        call.click()
        expect(call, "value == 'Expanded'")
        expectExists(output, "opening shows the output")
        call.click()
        expect(call, "value == 'Collapsed'")
        expectGone(output)
    }

    func testOpeningReasoningInAShortTranscriptKeepsFollowing() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "reason deeply")]), selecting: 0)
        let reasoning = app.buttons["Reasoning"]
        expectExists(reasoning)
        reasoning.click()
        expectExists(app.text("Thinking about deeply."))
        XCTAssertFalse(app.buttons["Scroll to Bottom"].waitForExistence(timeout: 2),
                       "nothing lies below, so no way back shows")
    }

    func testAFailedTurnShowsItsError() throws {
        let fixture = try launch(Spec(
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
        let id = fixture.sessions[0].id
        expectExists(app.text("You said: first one here"))
        try fixture.call("session/send", ["session_id": id, "text": "from elsewhere"])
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
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        let last = app.staticTexts["Line 80."]
        expectExists(last, "the transcript opens at its bottom")
        expectAtNewest()
        let jump = app.buttons["Scroll to Bottom"]
        scrollUp()
        XCTAssertFalse(last.isHittable)
        jump.click()
        expectGone(jump)
        eventually("the last line is back in view") { last.isHittable }
        expectAtNewest()
    }

    func testScrolledUpTheComposerIsOneRowUntilThePromptIsClicked() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        let settings = app.menuButton("composer-settings", "Test Model")
        expectExists(settings)
        scrollUp()
        expectGone(settings, "scrolled up, the composer leaves out its settings")
        expectGone(app.buttons["attach"], "scrolled up, the composer leaves out the attach button")
        clickInScroll(app.prompt)
        expectGone(app.buttons["Scroll to Bottom"], "clicking the prompt returns to the bottom")
        expectExists(settings, "at the bottom, the composer shows its settings again")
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
        // The first step takes the transcript from its bottom, which shrinks
        // the composer, and a scroll that begins as the shrink ends does not
        // move the transcript, so each later step begins once the composer
        // rests at one row.
        var steps = 0
        try scrollUpInSteps(transcript, until: first) {
            steps += 1
            if steps > 1 { expectOneRowComposer(before: steps) }
            transcript.scroll(byDeltaX: 0, deltaY: 300)
        }
        let jump = app.buttons["Scroll to Bottom"]
        jump.click()
        expectGone(jump)
        expectAtNewest()
        expectGone(first, "following again lays out the newest rows alone")
    }

    // expectOneRowComposer waits until the composer rests at one row: the
    // prompt centered in a row the action button's height, with the button
    // at its trailing end. The shrink brings their middles level only as it
    // ends. The prompt's frame is its scroll view's, which the composer lays
    // out; the text view inside it sizes to its text. Each reading comes from
    // one snapshot.
    private func expectOneRowComposer(before step: Int, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date.now.addingTimeInterval(10)
        var reading = "no snapshot"
        while true {
            if let all = try? elements(app.snapshot()),
               let prompt = all.first(where: {
                   $0.elementType == .scrollView && $0.children.contains { $0.identifier == "prompt" }
               }),
               let action = all.first(where: { $0.identifier == "composer-action" }) {
                if abs(prompt.frame.midY - action.frame.midY) <= 0.5 { return }
                reading = "prompt middle \(prompt.frame.midY), action button middle \(action.frame.midY)"
            }
            guard Date.now < deadline else {
                return XCTFail("before step \(step), the composer rests at one row: \(reading)", file: file, line: line)
            }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    func testStaysAtTheNewestRowAsRowsMeasureShorter() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["notes.txt": "notes\n"])],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "wide"),
            ]), selecting: 0)
        expectExists(app.text("You said: first one here"))
        // The Files inspector narrows the transcript, so the wide reply's
        // rows load tall and measure shorter once it closes.
        let files = app.checkBoxes["files"]
        files.click()
        expectExists(app.element("file-notes.txt"))
        app.session(fixture.sessions[1].id).click()
        expectExists(app.text("Paragraph 30:"), "the wide reply loads beside the inspector")
        files.click()
        expectAtNewest()
    }

    func testOpensARunningSessionAtItsNewestOutput() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "long"),
            ]), selecting: 0)
        let running = fixture.sessions[1].id
        try fixture.call("session/send", ["session_id": running, "text": "slow"])
        app.session(running).click()
        expectExists(app.text("Working 0."), "the running session shows its output")
        for check in 0..<5 {
            expectAtNewest()
            if check == 0 { attach("Opened") }
            RunLoop.current.run(until: .now.addingTimeInterval(1.4))
        }
        // Scrolled partway, content lies under both the toolbar and the
        // composer.
        scrollUp(by: 600)
        attach("Scrolled up")
        let line = try XCTUnwrap(midScreenLine(), "a line rests mid-screen")
        let top = line.frame.minY
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        XCTAssertEqual(line.frame.minY, top, accuracy: 1, "the view holds still as output streams below")
        app.buttons["Scroll to Bottom"].click()
        expectAtNewest()
    }

    // attach keeps a screenshot of the window, for the look at the scroll
    // edges under the toolbar and the composer.
    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    // scrollUp scrolls the transcript up by delta points, and checks that it
    // offers the way back to its bottom.
    private func scrollUp(by delta: CGFloat = 3000) {
        app.scrollViews.containing(.any, identifier: "row-reply").firstMatch.scroll(byDeltaX: 0, deltaY: delta)
        expectExists(app.buttons["Scroll to Bottom"], "scrolling up offers the way back")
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
        reasoning.click()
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
        jump.click()
        expectGone(jump)
        // The opened row stays open.
        expect(reasoning, "value == 'Expanded'")
    }

    func testSendingReturnsToTheBottom() throws {
        let fixture = try launch(Spec(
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
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("shell echo hi")
        expectExists(app.element("permission-request"), timeout: 20)
        scrollUp()
        app.buttons["Deny"].click()
        expectGone(app.buttons["Scroll to Bottom"], "answering returns to the bottom")
    }

    func testMessagesBetweenSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Receiver")]), selecting: 0)
        let sender = fixture.sessions[0]
        let receiver = app.session(labeled: "Receiver")
        expectExists(receiver, "the sender's child shows", timeout: 20)
        let receiverID = String(receiver.identifier.dropFirst("session-".count))
        expectExists(app.text("From Receiver"), "the child's first turn ends", timeout: 20)
        send("message \(receiverID) ping across")
        let sent = app.rows("sent-message").firstMatch
        expectExists(sent, "the sender shows the message it sent")
        XCTAssertTrue(sent.text("To Receiver").exists)
        XCTAssertTrue(sent.text("ping across").exists)
        receiver.click()
        expectExists(app.text("From \(sender.label)"), "the receiver shows who sent it")
        expectExists(app.text("ping across"), "the receiver shows the message")
    }

    func testAChildReportsToItsParent() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Helper")]), selecting: 0)
        let tool = app.rows("tool").firstMatch
        expectExists(tool, "the parent shows its create_session call")
        expectExists(app.text("From Helper"), "the child's final reply reaches the parent", timeout: 20)
    }

    // restingGap is how far the newest row ends above the prompt when the
    // transcript rests at its bottom, measured on a long session.
    private static let restingGap: CGFloat = 46

    // expectAtNewest waits until the transcript rests at its newest row: no
    // Scroll to Bottom button shows, and the lowest reply ends just above
    // the prompt rather than past the end. Each measurement comes from one
    // snapshot, so rows that move while it is taken cannot skew it.
    private func expectAtNewest(file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date.now.addingTimeInterval(10)
        var reading = "no snapshot"
        while true {
            if let all = try? elements(app.snapshot()),
               let prompt = all.first(where: { $0.identifier == "prompt" }),
               let bottom = all.filter({ $0.identifier == "row-reply" }).map(\.frame.maxY).max() {
                let jump = all.contains { $0.elementType == .button && $0.label == "Scroll to Bottom" }
                let gap = prompt.frame.minY - bottom
                if !jump && gap >= 0 && gap <= Self.restingGap + 16 { return }
                reading = "button \(jump), \(gap) points above the prompt"
            }
            guard Date.now < deadline else {
                return XCTFail("the transcript rests at its newest row: \(reading)", file: file, line: line)
            }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    // midScreenLine is the numbered line or streamed paragraph whose top
    // lies nearest the middle of the transcript.
    private func midScreenLine() -> XCUIElement? {
        let view = app.scrollViews.containing(.any, identifier: "row-reply").firstMatch.frame
        let lines = app.staticTexts.matching(NSPredicate(
            format: "value BEGINSWITH 'Line ' OR value BEGINSWITH 'Working ' OR label BEGINSWITH 'Line ' OR label BEGINSWITH 'Working '"))
        let nearest = lines.allElementsBoundByIndex.min {
            abs($0.frame.minY - view.midY) < abs($1.frame.minY - view.midY)
        }
        return nearest.map {
            let text = $0.label.isEmpty ? $0.value as? String ?? "" : $0.label
            return app.staticTexts.matching(NSPredicate(format: "value == %@ OR label == %@", text, text)).firstMatch
        }
    }
}
