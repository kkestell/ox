import XCTest

// The parts of OxUITestCase that the Mac and iPhone tests share. Each
// platform's OxUITestCase holds app and fixture and defines open(select:).
extension OxUITestCase {
    // requireClaude skips a test that needs Claude Code where it isn't
    // installed, since oxd reads Claude's models when it starts.
    func requireClaude() throws {
        if ProcessInfo.processInfo.environment["OX_CLAUDE"] == nil {
            throw XCTSkip("Claude Code isn't installed")
        }
    }

    // launch starts oxd from spec and opens Ox.app on it, on the session at
    // index selecting in spec's sessions if given.
    @discardableResult
    func launch(_ spec: Spec, selecting index: Int? = nil) throws -> Fixture {
        continueAfterFailure = false
        let fixture = try Fixture.start(spec)
        self.fixture = fixture
        addTeardownBlock { @MainActor in fixture.stop() }
        try open(select: index.map { fixture.sessions[$0].id })
        return fixture
    }

    // launchAsking starts a fake harness session that asks questions, the
    // questions of an AskUserQuestion call, and opens Ox.app on it.
    @discardableResult
    func launchAsking(_ questions: [[String: Any]]) throws -> Fixture {
        let input = try JSONSerialization.data(withJSONObject: ["questions": questions])
        let prompt = "approve AskUserQuestion " + String(decoding: input, as: UTF8.self)
        return try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: prompt, harness: "fake")]), selecting: 0)
    }

    // approvalResponse waits for the response the fixture's first session
    // gave its approval, which the fake harness returns as the tool call's
    // result.
    func approvalResponse(file: StaticString = #filePath, line: UInt = #line) throws -> [String: Any] {
        let id = fixture.sessions[0].id
        var text: String?
        eventually("the tool call returns", file: file, line: line) {
            text = (try? fixture.toolResults(id))?.last
            return text != nil
        }
        let response = try JSONSerialization.jsonObject(with: Data(XCTUnwrap(text, file: file, line: line).utf8))
        return try XCTUnwrap(response as? [String: Any], file: file, line: line)
    }

    // onScreen waits for the first element query matches that is on screen.
    // A control can match more than once, such as a menu item that the menu
    // bar also holds, unshown.
    func onScreen(
        _ query: XCUIElementQuery, _ message: String = "", timeout: TimeInterval = 10,
        file: StaticString = #filePath, line: UInt = #line
    ) -> XCUIElement {
        let deadline = Date.now.addingTimeInterval(timeout)
        repeat {
            if let shown = query.allElementsBoundByIndex.first(where: \.isHittable) { return shown }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        } while Date.now < deadline
        XCTFail("\(message) \(query)", file: file, line: line)
        return query.firstMatch
    }

    // expectOffScreen waits until no element query matches is on screen.
    func expectOffScreen(
        _ query: XCUIElementQuery, _ message: String = "", file: StaticString = #filePath, line: UInt = #line
    ) {
        eventually("\(message) \(query)", file: file, line: line) {
            !query.allElementsBoundByIndex.contains(where: \.isHittable)
        }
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

    // elements is snapshot and every element beneath it.
    func elements(_ snapshot: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        [snapshot] + snapshot.children.flatMap(elements)
    }

    // numberedLines is the "long" reply's laid out lines in snapshot, each
    // with its frame.
    func numberedLines(_ snapshot: XCUIElementSnapshot) -> [(text: String, frame: CGRect)] {
        elements(snapshot).filter { $0.elementType == .staticText }.compactMap { element in
            let text = element.label.isEmpty ? element.value as? String ?? "" : element.label
            return text.hasPrefix("Line ") ? (text, element.frame) : nil
        }
    }

    // scrollUpInSteps scrolls transcript up with step, which moves it the
    // same distance each time, until first, the "long" reply's first line, is
    // laid out, and one step more. It checks that every step moves the lines
    // already laid out that same distance, so the step that brings in earlier
    // rows leaves the rows in view in place. Each step's distance comes from
    // two snapshots, so rows that arrive between steps count. A step's scroll
    // and the rows it brings in reach the accessibility tree over several
    // updates, so each step waits until its move lands: the first two until
    // the lines move, which sets the usual distance, and each later one until
    // the lines have moved that distance.
    func scrollUpInSteps(
        _ transcript: XCUIElement, until first: XCUIElement, step: () -> Void,
        file: StaticString = #filePath, line: UInt = #line
    ) throws {
        typealias Line = (text: String, frame: CGRect)
        let middle = transcript.frame.midY
        func nearest(_ lines: [Line]) throws -> Line {
            try XCTUnwrap(
                lines.min { abs($0.frame.minY - middle) < abs($1.frame.minY - middle) },
                "the transcript shows numbered lines", file: file, line: line)
        }
        // landed waits until step number moves tracked, by expected when
        // given, and returns the lines laid out and the move.
        func landed(_ number: Int, _ tracked: Line, expected: CGFloat?) throws -> (lines: [Line], move: CGFloat) {
            let deadline = Date.now.addingTimeInterval(10)
            while true {
                let lines = numberedLines(try app.snapshot())
                let move = lines.first { $0.text == tracked.text }.map { $0.frame.minY - tracked.frame.minY }
                if let move, expected.map({ abs(move - $0) <= 4 }) ?? (move != 0) { return (lines, move) }
                if Date.now >= deadline {
                    let moved = try XCTUnwrap(move, "\(tracked.text) stays laid out", file: file, line: line)
                    if let expected {
                        XCTFail(
                            "step \(number) moved \(moved), expected \(expected) ± 4: the lines in view did not hold their place",
                            file: file, line: line)
                    } else {
                        XCTFail("step \(number) did not move the lines in view", file: file, line: line)
                    }
                    return (lines, moved)
                }
                RunLoop.current.run(until: .now.addingTimeInterval(0.1))
            }
        }
        var tracked = try nearest(numberedLines(app.snapshot()))
        var moves: [CGFloat] = []
        var arrived = false
        for _ in 0..<40 where !arrived {
            arrived = first.exists
            step()
            let (lines, move) = try landed(moves.count + 1, tracked, expected: moves.count >= 2 ? moves[1] : nil)
            moves.append(move)
            tracked = try nearest(lines)
        }
        XCTAssertTrue(arrived, "scrolling up lays out the first line", file: file, line: line)
        // The first step also takes the view from its bottom.
        let steady = moves.dropFirst()
        let usual = try XCTUnwrap(steady.first, "the transcript scrolls more than one step", file: file, line: line)
        XCTAssertGreaterThan(usual, 50, "a step scrolls up", file: file, line: line)
        for move in steady {
            XCTAssertEqual(
                move, usual, accuracy: 4, "every step moves the lines in view the same distance", file: file,
                line: line)
        }
    }
}

// colorQuestion takes one color, and sizesQuestion any of two sizes.
var colorQuestion: [String: Any] {
    [
        "question": "Which color?", "header": "Color",
        "options": [["label": "Red"], ["label": "Blue", "description": "The color of the sky"]],
    ]
}
var sizesQuestion: [String: Any] {
    [
        "question": "Which sizes?", "header": "Sizes", "multiSelect": true,
        "options": [["label": "Small"], ["label": "Large"]],
    ]
}

// named matches an element whose identifier, title, or label is name, as
// subscripting a query does.
func named(_ name: String) -> NSPredicate {
    NSPredicate(format: "identifier == %@ OR title == %@ OR label == %@", name, name, name)
}

// The app's elements, by the identifiers and labels the views give them.
extension XCUIApplication {
    func element(_ identifier: String) -> XCUIElement {
        descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    // session is a session's first row in the sidebar, and sessions every
    // row of it: one in each section, when a child is archived without its
    // parent or the other way.
    func session(_ id: String) -> XCUIElement { element("session-\(id)") }
    func sessions(_ id: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(identifier: "session-\(id)")
    }

    // session(labeled:) is the sidebar row whose session has label.
    func session(labeled label: String) -> XCUIElement {
        descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label == %@", label)).firstMatch
    }

    // draft(labeled:) is the sidebar row of the draft whose prompt starts
    // with label.
    func draft(labeled label: String) -> XCUIElement {
        descendants(matching: .any).matching(NSPredicate(format: "identifier == 'draft' AND label == %@", label))
            .firstMatch
    }

    // workspace is a workspace's heading under Workspaces, by its ID or its
    // name.
    func workspace(_ id: String) -> XCUIElement { element("workspace-\(id)") }
    func workspace(named name: String) -> XCUIElement {
        descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'workspace-' AND label == %@", name)).firstMatch
    }
    var prompt: XCUIElement { textViews["prompt"] }
    var action: XCUIElement { buttons["composer-action"] }

    // option is the shown question's option with label, a toggle.
    func option(_ label: String) -> XCUIElement { element("option-\(label)") }

    func rows(_ kind: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(identifier: "row-\(kind)")
    }

    // shellOutput is an opened shell call's output, which starts with the
    // command's exit status line.
    var shellOutput: XCUIElement {
        staticTexts.matching(NSPredicate(format: "value BEGINSWITH 'Exit code: 0' OR label BEGINSWITH 'Exit code: 0'"))
            .firstMatch
    }
}

extension XCUIElement {
    // text is the first text within the element that contains string.
    func text(_ string: String) -> XCUIElement {
        staticTexts.matching(NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", string, string)).firstMatch
    }
}
