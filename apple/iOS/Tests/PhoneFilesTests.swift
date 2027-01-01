import XCTest

// The files of a session, pushed over it.
final class PhoneFilesTests: OxUITestCase {
    // The tree is as it was after a look at a file, and so is the session after
    // the tree.
    func testAFileOpensFromTheTreeAndGoesBackToIt() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(
                name: "alpha", files: ["src/lib/new.swift": "let new = 1\n", "a10.txt": "ten", "b.md": "# Title\n"],
                committed: ["src/old.txt": "old", "a9.txt": "nine", "a10.txt": "10"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        expectExists(app.prompt)
        expectExists(app.navigationBars["Hello"].staticTexts["alpha"])
        XCTAssertFalse(app.navigationBars.buttons["Files"].exists)
        openPanel("Files")
        expectTitle("Files")
        let src = app.element("src")
        expectExists(src)
        XCTAssertLessThan(src.frame.minY, app.element("a9.txt").frame.minY, "folders come first")
        XCTAssertLessThan(app.element("a9.txt").frame.minY, app.element("a10.txt").frame.minY)
        expect(app.element("a10.txt"), "value CONTAINS 'Modified'")
        expect(src, "value CONTAINS 'Added'")
        src.tap()
        expectExists(app.element("old.txt"))
        expect(src, "value CONTAINS 'Expanded'")
        app.element("lib").tap()
        let new = app.element("new.swift")
        expectExists(new)
        new.tap()
        expectExists(app.navigationBars["new.swift"].staticTexts["src/lib"], "the title bar names the folder")
        expect(app.textViews["source"], "value CONTAINS 'let new = 1'")
        back()
        expectTitle("Files")
        expectExists(new, "the folders stay open")
        back()
        expectExists(app.prompt)
        openPanel("Files")
        expectExists(new, "the folders stay open while the session shows")
        app.element("b.md").tap()
        expectExists(app.text("Title"), "Markdown shows as a preview")
        app.navigationBars.buttons["Show Source"].tap()
        expect(app.textViews["source"], "value CONTAINS '# Title'")
        app.navigationBars.buttons["Show Preview"].tap()
        expectExists(app.text("Title"))
    }

    // Without wrap, the system's find goes sideways to a match far along.
    func testFindAndWrapInAFile() throws {
        let long = String(repeating: "spring ", count: 100) + "blade\n"
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["a.txt": "See `b.txt`.\n" + long, "b.md": "# Title\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        expectExists(app.prompt)
        openPanel("Files")
        app.element("a.txt").tap()
        let text = app.textViews["source"]
        expect(text, "value CONTAINS 'blade'")
        let screen = app.windows.firstMatch.frame.width
        XCTAssertEqual(text.frame.width, screen, accuracy: 1, "lines wrap at first")
        let wrap = app.navigationBars.buttons["Word Wrap"]
        wrap.tap()
        // The choice outlives the test.
        addTeardownBlock { @MainActor in wrap.tap() }
        eventually("the line goes on past the screen") { text.frame.width > 2 * screen }
        XCTAssertEqual(text.frame.minX, 0, accuracy: 1)
        app.navigationBars.buttons["Find"].tap()
        expect(app.searchFields.firstMatch, "hasKeyboardFocus == true")
        app.typeText("blade")
        let end = NSPredicate(format: "label BEGINSWITH 'Horizontal scroll bar' AND value == '100%'")
        expectExists(app.otherElements.matching(end).firstMatch, "the match is in view")
        app.buttons["find.doneButton"].tap()
        expectGone(app.searchFields.firstMatch)
        back()
        app.element("b.md").tap()
        expectExists(app.text("Title"))
        XCTAssertFalse(wrap.exists, "a preview has no lines")
        app.navigationBars.buttons["Find"].tap()
        expect(app.textViews["source"], "value CONTAINS '# Title'", "the source shows, to find in")
    }

    // A session is read once its transcript shows, not behind its files.
    func testATurnThatEndsBehindTheFilesIsUnread() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["a.txt": "one"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        let id = fixture.sessions[0].id
        expectExists(app.prompt)
        openPanel("Files")
        expectExists(app.element("a.txt"))
        try fixture.send("Again", to: id)
        try fixture.waitIdle(id)
        XCTAssertTrue(try fixture.unread(id))
        back()
        expectExists(app.text("You said: Again"))
        eventually("the session is read") { (try? fixture.unread(id)) == false }
    }
}
