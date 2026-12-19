import XCTest

// The parts of OxUITestCase that the Mac and iPhone tests share. Each
// platform's OxUITestCase holds app and fixture, and defines open(select:) and
// the steps each platform takes its own way, such as activate(_:), which
// clicks on the Mac and taps on the iPhone.
extension OxUITestCase {
    // launch starts oxd from spec and opens Ox.app on it, on spec's session
    // at index selecting when given.
    @discardableResult
    func launch(_ spec: Spec, selecting index: Int? = nil) throws -> Fixture {
        continueAfterFailure = false
        let fixture = try Fixture.start(spec)
        self.fixture = fixture
        addTeardownBlock { @MainActor in fixture.stop() }
        try open(select: index.map { fixture.sessions[$0].id })
        return fixture
    }

    // launchSession opens a session that has answered one prompt.
    func launchSession() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        activate(app.session(fixture.sessions[0].id))
        expectExists(app.prompt)
    }

    // launchRunning opens an idle session, then switches from it to a long
    // session while that one streams a slow reply, and waits for the reply's
    // first output.
    func launchRunning() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "long"),
            ]), selecting: 0)
        expectExists(app.text("You said: first one here"))
        let running = fixture.sessions[1].id
        // XCTest's snapshots and gestures can take much longer on CI than
        // locally. Keep the reply streaming until the test tears down oxd.
        try fixture.call("session/send", ["session_id": running, "text": "slow 180"])
        showSidebar()
        activate(app.session(running))
        expectExists(app.text("Working 0."), "the running session shows its output")
    }

    // expect waits until element satisfies format.
    func expect(
        _ element: XCUIElement, _ format: String, _ args: CVarArg..., timeout: TimeInterval = 10,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let predicate = NSPredicate(format: format, argumentArray: args)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        let result = XCTWaiter.wait(for: [expectation], timeout: timeout)
        XCTAssertEqual(
            result, .completed, "\(element) satisfies \(predicate.predicateFormat)", file: file, line: line)
    }

    // eventually waits until condition holds, for facts no predicate on one
    // element can state, such as the order of two rows.
    func eventually(
        _ message: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line,
        _ condition: () -> Bool
    ) {
        let deadline = Date.now.addingTimeInterval(timeout)
        while !condition() {
            guard Date.now < deadline else { return XCTFail(message, file: file, line: line) }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    func expectExists(
        _ element: XCUIElement, _ message: String = "", timeout: TimeInterval = 10,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(message) \(element)", file: file, line: line)
    }

    func expectGone(
        _ element: XCUIElement, _ message: String = "", timeout: TimeInterval = 10,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue(element.waitForNonExistence(timeout: timeout), "\(message) \(element)", file: file, line: line)
    }

    // waitForTurn waits until the shown session's turn ends, when the
    // composer's button turns from Stop back to Send.
    func waitForTurn(file: StaticString = #filePath, line: UInt = #line) {
        expect(app.action, "label == 'Send'", timeout: 20, file: file, line: line)
    }

    // send types text into the prompt and sends it.
    func send(_ text: String) {
        type(text)
        submit()
    }

    // scrollUp scrolls the transcript up, partway leaving it mid-transcript
    // near its bottom, and checks that it offers the way back to its bottom.
    func scrollUp(partway: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        scrollTranscript(partway: partway)
        expectExists(app.buttons["Scroll to Bottom"], "scrolling up offers the way back", file: file, line: line)
    }

    // elements is snapshot and every element beneath it.
    func elements(_ snapshot: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        [snapshot] + snapshot.children.flatMap(elements)
    }

    // lineInView waits for a numbered line or streamed paragraph in view, and
    // returns it by its text, so it stays the same line as rows move.
    func lineInView(file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let lines = app.staticTexts.matching(NSPredicate(
            format: "value BEGINSWITH 'Line ' OR value BEGINSWITH 'Working ' OR label BEGINSWITH 'Line ' OR label BEGINSWITH 'Working '"))
        var shown: XCUIElement?
        eventually("a line is in view", file: file, line: line) {
            shown = lines.allElementsBoundByIndex.first(where: \.isHittable)
            return shown != nil
        }
        guard let shown else { return lines.firstMatch }
        let text = shown.label.isEmpty ? shown.value as? String ?? "" : shown.label
        return app.staticTexts.matching(NSPredicate(format: "value == %@ OR label == %@", text, text)).firstMatch
    }
}

// The app's elements, by the identifiers and labels the views give them.
extension XCUIApplication {
    func element(_ identifier: String) -> XCUIElement {
        descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    // session is a session's row in the sidebar.
    func session(_ id: String) -> XCUIElement { element("session-\(id)") }

    // workspace is a workspace's heading under Workspaces, by its ID.
    func workspace(_ id: String) -> XCUIElement { element("workspace-\(id)") }
    var prompt: XCUIElement { textViews["prompt"] }
    // action is the composer's Send or Steer button, and stop its Stop button,
    // which shows beside it while a turn works.
    var action: XCUIElement { buttons["composer-action"] }
    var stop: XCUIElement { buttons["Stop"] }
    var transcript: XCUIElement { scrollViews.containing(.any, identifier: "row-reply").firstMatch }

    func rows(_ kind: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(identifier: "row-\(kind)")
    }
}

extension XCUIElement {
    // text is the first text within the element that contains string.
    func text(_ string: String) -> XCUIElement {
        staticTexts.matching(NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", string, string)).firstMatch
    }
}
