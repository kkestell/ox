import XCTest

// OxUITestCase starts a disposable oxd for each test and launches the test
// copy of Ox.app against it, with no saved window state. Both stop when the
// test ends, pass or fail.
@MainActor
class OxUITestCase: XCTestCase {
    var app: XCUIApplication!
    var fixture: Fixture!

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

    // choose opens the composer's settings menu and picks item from its
    // submenu. Return picks the item the pointer highlights; a click just
    // after the submenu opens can leave the menu open with nothing picked.
    func choose(_ submenu: String, _ item: String) {
        let parts = app.menuButtons.matching(identifier: "composer-settings")
        expectExists(parts.firstMatch)
        parts.element(boundBy: parts.count - 1).click()
        onScreen(app.menuItems.matching(NSPredicate(format: "title == %@", submenu))).hover()
        onScreen(app.menuItems.matching(NSPredicate(format: "title == %@", item))).hover()
        app.typeKey(.return, modifierFlags: [])
    }

    // clickInScroll clicks the center of an element inside a scroll view.
    // XCUITest finds no hit point inside a SwiftUI scroll view, so a plain
    // click tries to scroll the element into view and fails.
    func clickInScroll(_ element: XCUIElement) {
        expectExists(element)
        element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).click()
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

    // submit presses Return in the prompt.
    func submit() {
        app.prompt.typeText("\r")
    }
}

// The Mac app's elements beyond the ones both platforms share.
extension XCUIApplication {
    // section is the sidebar's switch to one of its sections, by title.
    func section(_ title: String) -> XCUIElement { radioButtons[title] }

    // menuButton is the part of the menu button identifier names that shows
    // title. A SwiftUI menu's label exposes each of its parts as a menu button.
    func menuButton(_ identifier: String, _ title: String) -> XCUIElement {
        menuButtons.matching(NSPredicate(format: "identifier == %@ AND title == %@", identifier, title)).firstMatch
    }

    var window: XCUIElement { windows.firstMatch }

    // dialogButton matches a button of the sheet over the window: an alert's
    // or the folder panel's. A Mac with a Touch Bar shows a second button of
    // the same name there, which takes no click.
    func dialogButton(_ name: String) -> XCUIElementQuery { sheets.buttons.matching(named(name)) }
}
