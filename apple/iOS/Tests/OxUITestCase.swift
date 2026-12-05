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

    // attach keeps a screenshot of the app.
    func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    // contextMenu long-presses element and chooses item.
    func contextMenu(_ element: XCUIElement, _ item: String) {
        let entry = openContextMenu(element, item)
        XCTAssertTrue(entry.isEnabled, "\(item) is enabled")
        entry.tap()
    }

    // openContextMenu long-presses element and returns its menu's item.
    func openContextMenu(_ element: XCUIElement, _ item: String) -> XCUIElement {
        expectExists(element)
        element.press(forDuration: 1)
        return onScreen(app.buttons.matching(named(item)), "the context menu has \(item)")
    }

    // tapOutside closes the open menu or popover, such as a confirmation
    // dialog, which iOS shows without a Cancel button, with a tap near the
    // top of the screen.
    func tapOutside() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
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

    // pick opens the menu identifier names and chooses item from it.
    func pick(_ identifier: String, _ item: String) {
        let menu = app.buttons[identifier]
        expectExists(menu)
        menu.tap()
        onScreen(app.buttons.matching(named(item)), "the menu has \(item)").tap()
    }

    // addWorkspace enters path in the open Add Workspace prompt and adds it.
    func addWorkspace(_ path: String) {
        let dialog = app.alerts["Add Workspace"]
        let folder = dialog.textFields.firstMatch
        expectExists(folder, "the path prompt opens")
        folder.tap()
        folder.typeText(path)
        let add = dialog.buttons["Add"]
        expect(add, "enabled == true")
        add.tap()
        expectGone(dialog)
    }

    // back taps the navigation bar's back button.
    func back() {
        let button = app.navigationBars.buttons["BackButton"]
        expectExists(button)
        button.tap()
    }

    // title waits until the navigation bar shows title.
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

    // paste chooses Paste from the prompt's edit menu.
    func paste() {
        expectExists(app.prompt)
        app.prompt.press(forDuration: 1)
        onScreen(app.menuItems.matching(named("Paste")), "the edit menu offers Paste").tap()
    }

    // section is the sidebar's switch to one of its sections, by title.
    func section(_ title: String) -> XCUIElement {
        app.segmentedControls["sidebar-section"].buttons[title]
    }
}
