import XCTest

// The files of a session, in tabs right of its chat.
final class MacFilesTests: OxUITestCase {
    @discardableResult
    private func launchFiles() throws -> Fixture {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: [
                "src/a.swift": "let a = 1\n", "b.txt": "two\n", "c.txt": "three\n", "d.md": "# Four\n",
                "long.txt": String(repeating: "blade ", count: 1000) + "\n",
            ])],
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
    // click keeps it. The menu's commands act on the tab shown, from the chat too.
    func testFilesOpenInTabsBesideTheChat() throws {
        try launchFiles()
        let width = app.prompt.frame.width
        type("Unsent")
        row("src").click()
        row("a.swift").click()
        expectExists(source("let a = 1"))
        XCTAssertLessThan(app.prompt.frame.maxX, source("let a = 1").frame.minX, "the file is right of the chat")
        XCTAssertLessThan(app.prompt.frame.width, width)
        expectAtNewest()
        attach("File")
        row("b.txt").click()
        expectExists(source("two"))
        expectGone(tab("a.swift"))
        row("b.txt").doubleClick()
        row("c.txt").click()
        expectExists(source("three"))
        XCTAssertTrue(tab("b.txt").exists, "a double click keeps the tab")

        app.prompt.click()
        app.typeKey(.tab, modifierFlags: .control)
        expectExists(source("two"))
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
        XCTAssertEqual(app.prompt.frame.width, width, accuracy: 1, "the chat has all the room again")
    }

    // SwiftUI crashed in this tree on these clicks while each folder was a
    // DisclosureGroup. It took folders open three deep in the one that closes.
    func testFoldersCloseWithOthersOpenInThem() throws {
        let files = [
            "lib/1/a", "lib/2/a", "lib/3/a", "lib/a", "lib/b",
            "src/api/1/a", "src/api/2/a", "src/api/3/a", "src/api/a", "src/api/b", "src/api/c", "src/api/d",
            "src/core/store/disk/e", "src/core/store/disk/cache/f",
        ]
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: Dictionary(uniqueKeysWithValues: files.map { ($0, "x\n") }))],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]), selecting: 0)
        app.checkBoxes["files"].click()
        for folder in ["src", "api", "core", "store", "api", "disk", "lib", "api", "cache"] {
            expectExists(row(folder))
            row(folder).click()
        }
        expectExists(row("f"))
        attach("Folders")
        row("core").click()
        expectGone(row("store"))
        row("core").click()
        expectExists(row("f"), "the folders in it open again with it")
    }

    // A Markdown file shows as a preview until its source is asked for.
    func testMarkdownHasAPreview() throws {
        try launchFiles()
        row("b.txt").click()
        expectExists(source("two"))
        let toggle = app.buttons["preview-toggle"]
        XCTAssertFalse(toggle.exists, "only Markdown has a preview")
        row("d.md").click()
        expectExists(app.staticTexts["Four"])
        attach("Preview")
        toggle.click()
        expectExists(source("# Four"))
        toggle.click()
        expectExists(app.staticTexts["Four"])
        expectGone(source("# Four"))
    }

    // Command-F finds in what was last used. A preview shows its source first.
    func testFindIsInTheFileOrTheChatLastUsed() throws {
        try launchFiles()
        row("d.md").click()
        expectExists(app.staticTexts["Four"])
        app.typeKey("f", modifierFlags: .command)
        expectExists(source("# Four"))
        eventually("the file has the system's find bar, beside the search of sessions") { app.searchFields.count == 2 }
        XCTAssertFalse(app.element("find").exists, "the chat has none")
        app.typeText("four")
        attach("Find in a file")
        app.typeKey(.escape, modifierFlags: [])
        app.prompt.click()
        app.typeKey("f", modifierFlags: .command)
        app.typeText("line 80")
        expectFindCount("1 of 1")
        attach("Find in the chat")
        endFind()
        app.typeText("Unsent")
        expect(app.prompt, "value == 'Unsent'")
    }

    func testLinesWrapWhenAsked() throws {
        try launchFiles()
        row("long.txt").click()
        let text = source("blade")
        expectExists(text)
        let window = app.windows.firstMatch.frame.width
        XCTAssertGreaterThan(text.frame.width, window, "the line goes on past the window")
        let wrap = app.checkBoxes["word-wrap"]
        wrap.click()
        // The choice outlives the test.
        addTeardownBlock { @MainActor in wrap.click() }
        eventually("the line wraps") { text.frame.width < window }
        attach("Word Wrap")
    }

    // A tab dropped on an edge gets a pane of its own there, and dropped on the
    // bar it left, goes back. The chat takes none, and is resized on its own.
    func testATabSplitsOffAndReturns() throws {
        try launchFiles()
        row("b.txt").doubleClick()
        expectExists(source("two"))
        row("c.txt").click()
        expectExists(source("three"))
        let panes = app.windows.firstMatch
        let window = panes.frame
        func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
            panes.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x - window.minX, dy: y - window.minY))
        }
        func drag(_ name: String, to end: XCUICoordinate) {
            tab(name).coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).click(forDuration: 0.1, thenDragTo: end)
        }
        let dividers = app.descendants(matching: .any).matching(identifier: "pane-divider")
        drag("c.txt", to: at(app.prompt.frame.midX, window.midY))
        XCTAssertEqual(dividers.count, 1, "the chat takes no tab")
        let narrow = app.prompt.frame.width
        app.checkBoxes["files"].click()
        eventually("the chat gets half of the room the panel leaves") { app.prompt.frame.width > narrow + 60 }
        let divider = dividers.firstMatch
        let x = divider.frame.midX
        divider.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .click(forDuration: 0.1, thenDragTo: at(x + 40, window.midY))
        XCTAssertEqual(divider.frame.midX, x + 40, accuracy: 3)
        expectAtNewest()

        drag("c.txt", to: source("three").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        expectExists(source("two"), "both files show")
        XCTAssertLessThan(source("two").frame.maxY, source("three").frame.minY)
        XCTAssertEqual(dividers.count, 2)
        attach("Split")
        drag("c.txt", to: tab("b.txt").coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        eventually("the pane goes") { dividers.count == 1 }
        XCTAssertLessThan(tab("b.txt").frame.minX, tab("c.txt").frame.minX)
    }

    // Files open in the pane last used, also after another session.
    func testASessionKeepsThePaneLastUsed() throws {
        let fixture = try launchFiles()
        row("b.txt").doubleClick()
        expectExists(source("two"))
        row("c.txt").doubleClick()
        expectExists(source("three"))
        tab("c.txt").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
            .click(forDuration: 0.1, thenDragTo: source("three").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        expectExists(source("two"), "both files show")
        source("two").click()
        app.session(fixture.sessions[1].id).click()
        expectGone(tab("b.txt"))
        app.session(fixture.sessions[0].id).click()
        expectExists(source("two"))
        app.prompt.click()
        row("src").click()
        row("a.swift").click()
        expectExists(source("let a = 1"))
        expectGone(source("two"), "the file opens in the pane last used")
        XCTAssertTrue(source("three").exists, "the other pane keeps its file")
    }
}
