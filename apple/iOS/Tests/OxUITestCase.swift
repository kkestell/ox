import XCTest

// OxUITestCase starts a disposable oxd for each test and launches Ox on the
// simulator against it, through the fixture's iPhone endpoint. Both stop when
// the test ends, pass or fail.
@MainActor
class OxUITestCase: XCTestCase {
    var app: XCUIApplication!
    var fixture: Fixture!

    // open launches Ox on the running fixture, as a relaunch does, on the
    // session select names or else the sidebar.
    func open(select: String? = nil) throws {
        let endpoint = try XCTUnwrap(fixture.endpoint, "run apple/iOS/test.py")
        let app = XCUIApplication()
        app.launchArguments = ["-macEndpoint", endpoint]
        if let select { app.launchArguments += ["-select", select] }
        app.launch()
        self.app = app
        addTeardownBlock { @MainActor in app.terminate() }
        if select == nil, let first = fixture.workspaces.values.first(where: { !$0.id.isEmpty }) {
            XCTAssertTrue(app.workspace(first.id).waitForExistence(timeout: 10), "the sidebar lists the workspaces")
        }
    }

    // A failure keeps the app's element tree beside its screenshot.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        if let app, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "Element tree"
            tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }

    func activate(_ element: XCUIElement) {
        element.tap()
    }

    // showSidebar goes back from the session to the sidebar.
    func showSidebar() {
        back()
    }

    // scrollTranscript swipes the transcript down, which scrolls it up.
    // Partway, it drags slowly and holds before it lifts, which scrolls by
    // the drag's length, under a third of the view.
    func scrollTranscript(partway: Bool = false) {
        guard partway else { return app.transcript.swipeDown() }
        let from = app.transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
        let to = app.transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
        from.press(forDuration: 0.1, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)
    }

    // settleComposer does nothing: a scroll on the iPhone moves the
    // transcript while the composer changes size.
    func settleComposer() {}

    // expectAtNewest waits until the transcript rests at its newest row: no
    // Scroll to Bottom button shows, and the lowest row ends at most 48
    // points above the prompt. The resting gap is about 32 points, and a view
    // past the end leaves about 50 more. Each measurement comes from one
    // snapshot, so rows that move while it is taken cannot skew it.
    func expectAtNewest(file: StaticString = #filePath, line: UInt = #line) {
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
    func midScreenText() throws -> (String, CGFloat) {
        let snapshot = try app.snapshot()
        let screen = snapshot.frame
        let nearest = try XCTUnwrap(texts(snapshot).filter { !$0.label.isEmpty }.min {
            abs($0.frame.minY - screen.midY) < abs($1.frame.minY - screen.midY)
        }, "the transcript shows texts")
        XCTAssertLessThan(abs(nearest.frame.minY - screen.midY), screen.height / 4, "a text lies mid-screen")
        return (nearest.label, nearest.frame.minY)
    }

    // texts is the transcript's texts in snapshot.
    func texts(_ snapshot: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        let rows = elements(snapshot).filter { $0.identifier.hasPrefix("row-") }
        return rows.flatMap(elements).filter { $0.elementType == .staticText }
    }

    // requireClaude skips a test that needs Claude Code where it isn't
    // installed, since oxd reads Claude's models when it starts.
    func requireClaude() throws {
        if ProcessInfo.processInfo.environment["OX_CLAUDE"] == nil {
            throw XCTSkip("Claude Code isn't installed")
        }
    }

    // onScreen waits for the first element query matches that is on screen.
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

    // contextMenu long-presses element and chooses item.
    func contextMenu(_ element: XCUIElement, _ item: String) {
        expectExists(element)
        element.press(forDuration: 1)
        let entry = onScreen(app.buttons.matching(named(item)), "the context menu has \(item)")
        XCTAssertTrue(entry.isEnabled, "\(item) is enabled")
        entry.tap()
    }

    // choose opens the composer's settings menu and picks item from its
    // submenu.
    func choose(_ submenu: String, _ item: String) {
        let settings = app.buttons["composer-settings"]
        expectExists(settings)
        settings.tap()
        onScreen(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", submenu))).tap()
        onScreen(app.buttons.matching(named(item))).tap()
    }

    // settingsShow waits until the composer's settings menu shows model.
    func settingsShow(_ model: String, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        expect(app.buttons["composer-settings"], "label CONTAINS %@", model, file: file, line: line)
    }

    // back taps the navigation bar's back button.
    func back() {
        let button = app.navigationBars.buttons["BackButton"]
        expectExists(button)
        button.tap()
    }

    // expectTitle waits until the navigation bar shows title.
    func expectTitle(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
        expectExists(app.navigationBars[title], "the title is \(title)", file: file, line: line)
    }

    // type types text into the prompt, tapping it first unless it has the
    // keyboard.
    func type(_ text: String) {
        expectExists(app.prompt, "the prompt shows")
        if app.prompt.value(forKey: "hasKeyboardFocus") as? Bool != true { app.prompt.tap() }
        app.prompt.typeText(text)
    }

    // submit taps Send.
    func submit() {
        expect(app.action, "label == 'Send' AND enabled == true")
        app.action.tap()
    }
}

// named matches an element whose identifier, title, or label is name, as
// subscripting a query does.
func named(_ name: String) -> NSPredicate {
    NSPredicate(format: "identifier == %@ OR title == %@ OR label == %@", name, name, name)
}

// The iPhone app's elements beyond the ones both platforms share.
extension XCUIApplication {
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
}
