import XCTest

final class PhoneUITests: XCTestCase {
    @MainActor
    func testOpenSessionsAndComposeWithReturn() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        let endpoint = try XCTUnwrap(environment["OX_TEST_ENDPOINT"], "Run apple/iOS/test.py")
        let path = try XCTUnwrap(environment["OX_TEST_WORKSPACE"])
        let existingLabel = try XCTUnwrap(environment["OX_TEST_SESSION_LABEL"])
        let app = XCUIApplication()
        app.launchArguments = ["-macEndpoint", endpoint]
        app.launch()

        let existingSession = app.staticTexts[existingLabel].firstMatch
        XCTAssertTrue(existingSession.waitForExistence(timeout: 10))
        existingSession.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 10))

        app.buttons["Files"].tap()
        let src = app.staticTexts["src"]
        XCTAssertTrue(src.waitForExistence(timeout: 10))
        src.tap()
        XCTAssertTrue(app.staticTexts["main.go"].waitForExistence(timeout: 10))
        attach(app, "Files")
        app.staticTexts["notes.txt"].tap()
        let file = app.textViews.matching(NSPredicate(format: "value == %@", "Hello from Ox.\n")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        attach(app, "File")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["main.go"].waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 10))

        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(existingSession.waitForExistence(timeout: 10))

        let add = app.buttons["Add Workspace"]
        XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        add.tap()
        let dialog = app.alerts["Add Workspace"]
        let folder = dialog.textFields.firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 5))
        folder.tap()
        folder.typeText(path)
        let confirm = dialog.buttons["Add"]
        XCTAssertTrue(confirm.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        confirm.tap()

        let workspace = URL(fileURLWithPath: path).lastPathComponent
        let heading = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'workspace-' AND label == %@", workspace)).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 10))
        heading.press(forDuration: 1)
        let new = app.buttons["New Session…"].firstMatch
        XCTAssertTrue(new.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        new.tap()

        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        let draft = "First line.\nSecond line."
        editor.typeText(draft)
        XCTAssertEqual(editor.value as? String, draft)
        XCTAssertTrue(app.buttons["Send"].firstMatch.isEnabled)
    }

    // The running session streams for the whole run, over a connection
    // that delays each chunk 150 ms each way.
    @MainActor
    func testOpensARunningSessionAtItsNewestOutput() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        let endpoint = try XCTUnwrap(environment["OX_TEST_ENDPOINT"], "Run apple/iOS/test.py")
        let label = try XCTUnwrap(environment["OX_TEST_RUNNING_LABEL"])
        let app = XCUIApplication()
        app.launchArguments = ["-macEndpoint", endpoint]
        app.launch()

        let session = app.staticTexts[label].firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 10))
        session.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Working '")).firstMatch
            .waitForExistence(timeout: 10), "the running session shows its output")

        for check in 0..<5 {
            try expectAtNewest(app)
            if check == 0 { attach(app, "Opened") }
            if check < 4 { RunLoop.current.run(until: .now.addingTimeInterval(1.75)) }
        }

        app.scrollViews.firstMatch.swipeDown()
        let jump = app.buttons["Scroll to Bottom"]
        XCTAssertTrue(jump.waitForExistence(timeout: 10), "scrolling up offers the way back")
        attach(app, "Scrolled up")
        try expectHoldsStill(app)

        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 10))
        try expectAtNewest(app)
    }

    @MainActor
    func testKeepsItsPlaceAcrossFiles() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        let endpoint = try XCTUnwrap(environment["OX_TEST_ENDPOINT"], "Run apple/iOS/test.py")
        let label = try XCTUnwrap(environment["OX_TEST_RUNNING_LABEL"])
        let app = XCUIApplication()
        app.launchArguments = ["-macEndpoint", endpoint]
        app.launch()

        let session = app.staticTexts[label].firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 10))
        session.tap()
        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        app.scrollViews.firstMatch.swipeDown()
        let jump = app.buttons["Scroll to Bottom"]
        XCTAssertTrue(jump.waitForExistence(timeout: 10), "scrolling up offers the way back")
        let (text, top) = try midScreenText(app)

        app.buttons["Files"].tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        RunLoop.current.run(until: .now.addingTimeInterval(2))
        let snapshot = try app.snapshot()
        let back = try XCTUnwrap(texts(snapshot).first { $0.label == text }, "\(text) stays laid out")
        XCTAssertEqual(back.frame.minY, top, accuracy: 1, "the view keeps its place across Files")
        XCTAssertTrue(elements(snapshot).contains { $0.elementType == .button && $0.label == "Scroll to Bottom" },
                      "the way back still shows")
    }

    // expectAtNewest checks, from one snapshot, that the transcript rests at
    // its newest row: no Scroll to Bottom button shows, and the lowest row
    // ends at most 48 points above the editor. The resting gap is about 32
    // points, and a view past the end leaves about 50 more.
    @MainActor
    private func expectAtNewest(_ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) throws {
        let snapshot = try app.snapshot()
        let all = elements(snapshot)
        XCTAssertFalse(all.contains { $0.elementType == .button && $0.label == "Scroll to Bottom" },
                       "no Scroll to Bottom button shows", file: file, line: line)
        let editor = try XCTUnwrap(all.first { $0.elementType == .textView }, "the editor shows",
                                   file: file, line: line)
        let bottom = try XCTUnwrap(all.filter { $0.identifier.hasPrefix("row-") }.map(\.frame.maxY).max(),
                                   "rows show", file: file, line: line)
        let gap = editor.frame.minY - bottom
        XCTAssertGreaterThanOrEqual(gap, 0, "the newest row ends \(-gap) points under the editor",
                                    file: file, line: line)
        XCTAssertLessThanOrEqual(gap, 48, "the newest row ends \(gap) points above the editor", file: file, line: line)
    }

    // expectHoldsStill checks that a mid-screen text stays where it is
    // through 3 seconds of streaming.
    @MainActor
    private func expectHoldsStill(_ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) throws {
        let (text, top) = try midScreenText(app)
        RunLoop.current.run(until: .now.addingTimeInterval(3))
        let moved = try XCTUnwrap(texts(try app.snapshot()).first { $0.label == text }, "\(text) stays laid out",
                                  file: file, line: line)
        XCTAssertEqual(moved.frame.minY, top, accuracy: 1, "the view holds still as output streams below",
                       file: file, line: line)
    }

    // midScreenText returns the label and top of the text whose top lies
    // nearest the middle of the screen. The stand-in streams numbered
    // paragraphs, so one always lies there.
    @MainActor
    private func midScreenText(_ app: XCUIApplication) throws -> (String, CGFloat) {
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

    // elements is snapshot and every element beneath it.
    private func elements(_ snapshot: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        [snapshot] + snapshot.children.flatMap(elements)
    }

    @MainActor
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
