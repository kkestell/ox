import XCTest

// The files of a session, in tabs beside its chat.
final class MacFilesTests: OxUITestCase {
    @discardableResult
    private func launchFiles() throws -> Fixture {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["src/a.swift": "let a = 1\n", "b.txt": "two\n", "c.txt": "three\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "long"), SessionSpec(workspace: "alpha", prompt: "Hello.")]),
            selecting: 0)
        expectExists(app.text("Line 80."))
        app.checkBoxes["files"].click()
        expectExists(row("b.txt"))
        return fixture
    }

    // row is a file's or folder's row in the tree.
    private func row(_ name: String) -> XCUIElement { app.outlines["Files"].descendants(matching: .any)[name].firstMatch }

    private func tab(_ name: String) -> XCUIElement { app.element("tab-\(name)") }

    private func source(_ text: String) -> XCUIElement {
        app.textViews.matching(NSPredicate(format: "identifier == 'source' AND value CONTAINS %@", text)).firstMatch
    }

    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    // A click opens a file in the place of the last one clicked, and a double
    // click keeps it. The menu's commands act on the tab shown.
    func testFilesOpenInTabs() throws {
        try launchFiles()
        XCTAssertFalse(tab("Chat").exists, "the chat alone has no tab")
        row("src").click()
        row("a.swift").click()
        expectExists(source("let a = 1"))
        expectGone(app.prompt, "the file covers the chat")
        row("b.txt").click()
        expectExists(source("two"))
        expectGone(tab("a.swift"))
        row("b.txt").doubleClick()
        row("c.txt").click()
        expectExists(source("three"))
        XCTAssertTrue(tab("b.txt").exists, "a double click keeps the tab")

        app.typeKey(.tab, modifierFlags: .control)
        expectExists(app.prompt)
        expectAtNewest()
        type("Unsent")
        app.typeKey(.tab, modifierFlags: [.control, .shift])
        expectExists(source("three"))
        app.typeKey(",", modifierFlags: .command)
        eventually("Settings opens") { app.windows.count == 2 }
        app.typeKey("w", modifierFlags: .command)
        eventually("Settings closes") { app.windows.count == 1 }
        XCTAssertTrue(tab("c.txt").exists, "closing Settings leaves the tab")
        app.typeKey("w", modifierFlags: .command)
        expectGone(tab("c.txt"))
        app.typeKey("w", modifierFlags: .command)
        expectGone(tab("b.txt"))
        expect(app.prompt, "value == 'Unsent'")
        XCTAssertFalse(tab("Chat").exists)
    }

    // A tab dropped on an edge gets a pane of its own there, and dropped on the
    // bar it left, goes back.
    func testATabSplitsOffAndReturns() throws {
        try launchFiles()
        row("b.txt").click()
        expectExists(source("two"))
        let panes = app.windows.firstMatch
        let from = tab("b.txt").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
        let file = source("two").frame
        let window = panes.frame
        func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
            panes.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x - window.minX, dy: y - window.minY))
        }
        from.click(forDuration: 0.1, thenDragTo: at(tab("Chat").frame.minX + 40, app.windows.firstMatch.frame.midY))
        expectExists(app.prompt, "the chat shows beside the file")
        expectAtNewest()
        XCTAssertLessThan(source("two").frame.maxX, app.prompt.frame.minX, "the file is on the left")
        XCTAssertLessThan(source("two").frame.width, file.width * 0.6)
        attach("Split")

        let divider = app.element("pane-divider")
        let x = divider.frame.midX
        divider.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .click(forDuration: 0.1, thenDragTo: at(x - 60, app.windows.firstMatch.frame.midY))
        XCTAssertEqual(divider.frame.midX, x - 60, accuracy: 3)

        tab("b.txt").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
            .click(forDuration: 0.1, thenDragTo: tab("Chat").coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        expectGone(divider)
        XCTAssertLessThan(tab("Chat").frame.minX, tab("b.txt").frame.minX)
    }

    // Files open in the pane last used, also after another session.
    func testASessionKeepsThePaneLastUsed() throws {
        let fixture = try launchFiles()
        row("b.txt").click()
        expectExists(source("two"))
        tab("b.txt").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
            .click(forDuration: 0.1, thenDragTo: source("two").coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)))
        expectExists(app.prompt, "the chat shows beside the file")
        source("two").click()
        app.session(fixture.sessions[1].id).click()
        expectGone(tab("b.txt"))
        app.session(fixture.sessions[0].id).click()
        expectExists(source("two"))
        row("c.txt").click()
        expectExists(source("three"))
        XCTAssertTrue(app.prompt.exists, "the file leaves the chat be")
        app.prompt.click()
        row("src").click()
        row("a.swift").click()
        expectExists(source("let a = 1"))
        expectGone(app.prompt, "the file opens over the chat, last used")
        XCTAssertTrue(source("three").exists, "the other pane keeps its file")
    }
}
