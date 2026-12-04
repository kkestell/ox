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
            sessions: [SessionSpec(workspace: "alpha", prompt: "reason deeply")]), selecting: 0)
        let reasoning = app.buttons["Reasoning"]
        expectExists(reasoning)
        XCTAssertEqual(reasoning.value as? String, "Collapsed")
        XCTAssertFalse(app.text("Thinking about deeply.").exists, "reasoning starts closed")
        reasoning.click()
        expect(reasoning, "value == 'Expanded'")
        expectExists(app.text("Thinking about deeply."))
        reasoning.click()
        expectGone(app.text("Thinking about deeply."))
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

    func testJumpsBackToTheBottom() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        let last = app.staticTexts["Line 80."]
        expectExists(last, "the transcript opens at its bottom")
        let jump = app.buttons["Scroll to Bottom"]
        XCTAssertFalse(jump.exists)
        app.scrollViews.containing(.any, identifier: "row-reply").firstMatch.scroll(byDeltaX: 0, deltaY: 3000)
        expectExists(jump, "scrolling up offers the way back")
        XCTAssertFalse(last.isHittable)
        jump.click()
        expectGone(jump)
        eventually("the last line is back in view") { last.isHittable }
    }

    func testMessagesBetweenSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "sender one here"),
                SessionSpec(workspace: "alpha", prompt: "receiver one here"),
            ]))
        let sender = fixture.sessions[0], receiver = fixture.sessions[1]
        app.session(sender.id).click()
        send("message \(receiver.id) ping across")
        let sent = app.rows("sent-message").firstMatch
        expectExists(sent, "the sender shows the message it sent")
        XCTAssertTrue(sent.text("To \(receiver.label)").exists)
        XCTAssertTrue(sent.text("ping across").exists)
        app.session(receiver.id).click()
        expectExists(app.text("From \(sender.label)"), "the receiver shows who sent it")
        XCTAssertTrue(app.text("ping across").exists)
    }

    func testAChildReportsToItsParent() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Helper")]), selecting: 0)
        let tool = app.rows("tool").firstMatch
        expectExists(tool, "the parent shows its create_session call")
        expectExists(app.text("From Helper"), "the child's final reply reaches the parent", timeout: 20)
    }
}
