import XCTest

// The transcript across the background and Processes, and opening calls and processes.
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
        try fixture.send("long 220", to: id)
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

    // Processes is pushed over the session, and going back finds the view where
    // it was.
    func testKeepsItsPlaceAcrossProcesses() throws {
        try launchRunning()
        scrollUp()
        let (text, top) = try midScreenText()
        openPanel("Processes")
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
        XCTAssertEqual(kept, top, accuracy: 1, "the view keeps its place across Processes")
        XCTAssertTrue(app.buttons["Scroll to Bottom"].exists, "the way back still shows")
    }

    // Changes is pushed over the session. Its files open to diffs as tall as
    // they are, which the list scrolls past as one.
    func testChangesOpenToTheirDiffs() throws {
        let lines = (1...60).map { "line \($0)\n" }.joined()
        try launch(Spec(
            workspaces: [WorkspaceSpec(
                name: "alpha", files: ["src/a.txt": "one\nthree\n", "b.txt": lines],
                committed: ["src/a.txt": "one\ntwo\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        expectExists(app.prompt)
        openPanel("Changes")
        let changed = app.buttons.matching(NSPredicate(format: "label CONTAINS 'a.txt'")).firstMatch
        let added = app.buttons.matching(NSPredicate(format: "label CONTAINS 'b.txt'")).firstMatch
        expectExists(changed)
        XCTAssertEqual(changed.label, "Modified, a.txt, src, +1, −1")
        XCTAssertEqual(added.label, "Added, b.txt, +60")
        expectExists(app.navigationBars["Changes"].staticTexts["main"], "the title bar names the branch")
        changed.tap()
        expectExists(app.staticTexts["three"])
        added.tap()
        let last = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'line 60'")).firstMatch
        expectExists(last)
        XCTAssertGreaterThan(last.frame.height, 600)
        let top = changed.frame.minY
        last.swipeUp()
        XCTAssertLessThan(changed.frame.minY, top - 100, "a swipe on a diff scrolls the list")
        app.buttons["Branch"].tap()
        expectExists(app.staticTexts["Nothing to Merge into main"])
        back()
        expectExists(app.prompt)
    }

    // Reopened after a commit that oxd has yet to see, Changes opens with the
    // comparison that has some.
    func testChangesReopenOnWhatWasCommitted() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["a.txt": "two\n"], committed: ["a.txt": "one\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        expectExists(app.prompt)
        let file = app.buttons["Modified, a.txt, +1, −1"]
        openPanel("Changes")
        expectExists(file)
        XCTAssertTrue(app.buttons["Uncommitted"].isSelected)
        back()
        expectExists(app.prompt)
        try fixture.commit("alpha")
        openPanel("Changes")
        expectExists(app.staticTexts["1 commit not in main"])
        expectExists(file)
        XCTAssertTrue(app.buttons["Branch"].isSelected)
    }

    func testTheSessionMenuCountsRunningProcesses() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell Stay running: sleep 86400")]), selecting: 0)
        expectExists(app.buttons["Allow"])
        app.buttons["Allow"].tap()
        let menu = app.navigationBars.buttons["Session · Processes · 1 running"]
        expectExists(menu)
        menu.tap()
        app.buttons["Processes · 1 running"].tap()
        expectExists(app.staticTexts["Running"])
    }

    func testProcessHeadersKeepTheirSizeAndPosition() throws {
        let description = "Find shell tool descriptions in the server and development scripts"
        let command = "timeout 30 rg -n 'Run a fresh bash|mcp__ox__shell|When .*shell|Run commands with|description.*command' "
            + "crates scripts -g '!*.json*' -g '!*.lock' | cut -c1-200 | head -75"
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
        openPanel("Processes")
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
    func testACallOpensOnATap() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long")]), selecting: 0)
        expectExists(app.staticTexts["Line 80."])
        send("shell Print greeting: echo hi")
        expectExists(app.buttons["Allow"])
        app.buttons["Allow"].tap()
        waitForTurn()
        expectAtNewest()
        let call = app.buttons["Done, Print greeting"]
        let command = app.staticTexts.matching(named("echo hi")).firstMatch
        XCTAssertEqual(call.value as? String, "Collapsed")
        XCTAssertFalse(command.exists, "a call starts closed")
        call.tap()
        expect(call, "value == 'Expanded'")
        expectExists(command)
        expectExists(app.buttons["Scroll to Bottom"], "opening the row holds the view still")
        call.tap()
        expect(call, "value == 'Collapsed'")
        expectGone(command)
    }
}
