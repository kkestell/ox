import XCTest

// OxUITestCase starts a disposable oxd for each test and launches the test
// copy of Ox.app against it, with no saved window state. Both stop when the
// test ends, pass or fail.
@MainActor
class OxUITestCase: XCTestCase {
    var app: XCUIApplication!
    var fixture: Fixture!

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

    // open launches Ox.app on the running fixture, as a relaunch does.
    func open(select: String? = nil) throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["OX_TEST_APP"], "run apple/macOS/test.py")
        let app = XCUIApplication(url: URL(filePath: path))
        app.launchArguments = ["--socket", fixture.socket, "-ApplePersistenceIgnoreState", "YES"]
        if let select { app.launchArguments += ["-select", select] }
        app.launch()
        self.app = app
        addTeardownBlock { @MainActor in app.terminate() }
        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 10), "the window opens")
        if let first = fixture.workspaces.values.first(where: { !$0.id.isEmpty }) {
            XCTAssertTrue(app.workspace(first.id).waitForExistence(timeout: 10), "the sidebar lists the workspaces")
        }
    }

    // A failure keeps the windows' element trees beside its screenshot. The
    // menu bar stays out: its Apple menu lists the user's recent items.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        if let app, app.state == .runningForeground || app.state == .runningBackground {
            let windows = app.windows.allElementsBoundByIndex.map(\.debugDescription)
            let menus = app.windows.menus.allElementsBoundByIndex.map(\.debugDescription)
            let tree = XCTAttachment(string: (windows + menus).joined(separator: "\n"))
            tree.name = "Element tree"
            tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }

    // menu chooses item from the menu bar's menu named title.
    func menu(_ title: String, _ item: String) {
        app.menuBars.menuBarItems[title].click()
        let entry = app.menuBars.menuItems[item]
        XCTAssertTrue(entry.waitForExistence(timeout: 5), "\(title) › \(item) exists")
        entry.click()
    }

    // contextMenu right-clicks element and chooses item.
    func contextMenu(_ element: XCUIElement, _ item: String) {
        let entry = openContextMenu(element, item)
        XCTAssertTrue(entry.isEnabled, "\(item) is enabled")
        entry.click()
    }

    // openContextMenu right-clicks element and returns its menu's item. The
    // menu bar's items match by title too, but only an open menu's are
    // hittable.
    func openContextMenu(_ element: XCUIElement, _ item: String) -> XCUIElement {
        element.rightClick()
        return onScreen(app.menuItems.matching(NSPredicate(format: "title == %@", item)), "the context menu has \(item)")
    }

    // onScreen waits for the first element query matches that is on screen.
    // A control can match more than once, such as a menu item that the menu
    // bar also holds, unshown, or a dialog's button on some Macs.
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

    // choose opens the composer's settings menu and picks item from its
    // submenu.
    func choose(_ submenu: String, _ item: String) {
        let parts = app.menuButtons.matching(identifier: "composer-settings")
        expectExists(parts.firstMatch)
        parts.element(boundBy: parts.count - 1).click()
        onScreen(app.menuItems.matching(NSPredicate(format: "title == %@", submenu))).hover()
        onScreen(app.menuItems.matching(NSPredicate(format: "title == %@", item))).click()
    }

    // paste presses Command-V in the focused prompt.
    func paste() {
        app.typeKey("v", modifierFlags: .command)
    }

    // type types text into the prompt, which has focus whenever the
    // composer appears.
    func type(_ text: String) {
        expectExists(app.prompt, "the prompt shows")
        app.prompt.typeText(text)
    }

    // send types text into the prompt and presses Return.
    func send(_ text: String) {
        type(text + "\r")
    }

    // waitForTurn waits until the shown session's turn ends, when the
    // composer's button turns from Stop back to Send.
    func waitForTurn(file: StaticString = #filePath, line: UInt = #line) {
        expect(app.action, "label == 'Send'", timeout: 20, file: file, line: line)
    }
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
    // row of it: one under Active while it is not parked, and one in its
    // workspace's group.
    func session(_ id: String) -> XCUIElement { element("session-\(id)") }
    func sessions(_ id: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(identifier: "session-\(id)")
    }

    // session(labeled:) is the sidebar row whose session has label.
    func session(labeled label: String) -> XCUIElement {
        descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'session-' AND label == %@", label)).firstMatch
    }

    // workspace is a workspace's heading under Workspaces, by its ID or its
    // name, and group one of the sidebar's top headings: active, workspaces,
    // or archived.
    func workspace(_ id: String) -> XCUIElement { element("workspace-\(id)") }
    func workspace(named name: String) -> XCUIElement {
        descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'workspace-' AND label == %@", name)).firstMatch
    }
    func group(_ name: String) -> XCUIElement { element("group-\(name)") }
    var prompt: XCUIElement { textViews["prompt"] }
    var action: XCUIElement { buttons["composer-action"] }
    var settingsMenu: XCUIElement { element("composer-settings") }

    // menuButton is the part of the menu button identifier names that shows
    // title. A SwiftUI menu's label exposes each of its parts as a menu button.
    func menuButton(_ identifier: String, _ title: String) -> XCUIElement {
        menuButtons.matching(NSPredicate(format: "identifier == %@ AND title == %@", identifier, title)).firstMatch
    }

    func rows(_ kind: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(identifier: "row-\(kind)")
    }

    var window: XCUIElement { windows.firstMatch }
}

extension XCUIElement {
    // text is the first text within the element that contains string.
    func text(_ string: String) -> XCUIElement {
        staticTexts.matching(NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", string, string)).firstMatch
    }
}
