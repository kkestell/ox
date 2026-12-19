import XCTest

// The transcript across the background and Files, and opening reasoning and processes.
final class PhoneTranscriptTests: OxUITestCase {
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
        try fixture.call("session/send", ["session_id": id, "text": "long 220"])
        try fixture.waitIdle(id)
        app.activate()
        expectExists(app.staticTexts["Line 220."], "the newest output is laid out")
        expectAtNewest()
    }

    // The keyboard rising under the prompt lifts the newest row with it.
    func testTheKeyboardKeepsTheNewestRowInView() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        expectAtNewest()
        app.prompt.tap()
        expectExists(app.keyboards.firstMatch, "the keyboard shows")
        expectAtNewest()
    }

    // Files is pushed over the session, and going back finds the view where
    // it was.
    func testKeepsItsPlaceAcrossFiles() throws {
        try launchRunning()
        scrollUp()
        let (text, top) = try midScreenText()
        app.buttons["More"].tap()
        app.buttons["Files"].tap()
        expectGone(app.prompt)
        back()
        expectExists(app.prompt)
        // place is where text rests, or nil while it is not laid out.
        func place() -> CGFloat? {
            (try? app.snapshot()).flatMap { texts($0).first { $0.label == text }?.frame.minY }
        }
        eventually("\(text) returns to its place") { place().map { abs($0 - top) <= 1 } ?? false }
        RunLoop.current.run(until: .now.addingTimeInterval(2))
        let kept = try XCTUnwrap(place(), "\(text) stays laid out")
        XCTAssertEqual(kept, top, accuracy: 1, "the view keeps its place across Files")
        XCTAssertTrue(app.buttons["Scroll to Bottom"].exists, "the way back still shows")
    }

    func testRunningProcessIsReachableWithoutOpeningMore() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell Stay running: sleep 86400")]), selecting: 0)
        expectExists(app.buttons["Allow"])
        app.buttons["Allow"].tap()
        let shortcut = app.navigationBars.buttons["Processes · 1 running"]
        expectExists(shortcut)
        shortcut.tap()
        expectExists(app.staticTexts["Running"])
    }

    func testProcessHeadersKeepTheirSizeAndPosition() throws {
        let description = "Find shell tool descriptions in the server and development scripts"
        let command = "timeout 30 rg -n 'Run a fresh bash|mcp__ox__shell|When .*shell|Run commands with|description.*command' "
            + "internal scripts -g '!*.json*' -g '!**/*_test.go' -g '!*.sum' | cut -c1-200 | head -75"
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell \(description): \(command)")]), selecting: 0)
        expectExists(app.buttons["Allow"])
        app.buttons["Allow"].tap()
        waitForTurn()
        send("shell Print status: echo ok")
        expectExists(app.buttons["Allow"])
        app.buttons["Allow"].tap()
        waitForTurn()
        XCTAssertFalse(app.buttons["Processes"].exists)
        app.buttons["More"].tap()
        app.buttons["Processes"].tap()
        let short = app.buttons["Done, Print status"]
        let wrapped = app.staticTexts[description]
        expectExists(short)
        expectExists(wrapped)
        let title = short.staticTexts["Print status"].frame
        let icon = short.images["terminal"].frame
        let size = wrapped.frame.size
        XCTAssertGreaterThan(size.height, title.height)
        XCTAssertLessThan(size.height, 3 * title.height)
        let long = app.buttons["Done, \(description)"]
        XCTAssertEqual(short.images["chevron.right"].frame.midX, long.images["chevron.right"].frame.midX, accuracy: 1)
        for state in ["Expanded", "Collapsed"] {
            short.tap()
            expect(short, "value == %@", state)
            XCTAssertEqual(short.staticTexts["Print status"].frame, title)
            XCTAssertEqual(short.images["terminal"].frame, icon)
            XCTAssertEqual(wrapped.frame.size, size)
        }
        wrapped.tap()
        expectExists(app.staticTexts.matching(named(command)).firstMatch)
    }

    // Opening a row holds the view still, so its content opens below its
    // header and the bottom leaves the view.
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
        XCTAssertFalse(app.text("Weighing deeply.").exists, "reasoning starts closed")
        reasoning.tap()
        expect(reasoning, "value == 'Expanded'")
        expectExists(app.text("Weighing deeply."))
        expectExists(app.buttons["Scroll to Bottom"], "opening the row holds the view still")
        reasoning.tap()
        expect(reasoning, "value == 'Collapsed'")
        expectGone(app.text("Weighing deeply."))
    }
}
