import XCTest

// The transcript beside the inspector, and what the inspector shows.
final class MacTranscriptTests: OxUITestCase {
    // A reply opens its own menu, not that of its selected text, on a
    // right-click and a Control-click.
    func testCopiesAReplyWhoseTextIsSelected() throws {
        let prompt = "**First**\n\nSecond paragraph."
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: prompt)]), selecting: 0)
        let paragraph = app.staticTexts["Second paragraph."]
        expectExists(paragraph)
        let word = paragraph.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 20, dy: 8))
        let opens: [() -> Void] = [
            { word.rightClick() }, { XCUIElement.perform(withKeyModifiers: .control) { word.click() } },
        ]
        for open in opens {
            word.doubleClick()
            open()
            let copy = app.windows.menuItems["Copy as Markdown"].firstMatch
            expectExists(copy)
            XCTAssertFalse(app.windows.menuItems["Copy"].exists)
            activate(copy)
            activate(app.prompt)
            app.typeKey("a", modifierFlags: .command)
            app.typeKey("v", modifierFlags: .command)
            expect(app.prompt, "value == %@", "You said: " + prompt)
            app.typeKey("a", modifierFlags: .command)
            app.typeKey(.delete, modifierFlags: [])
        }
    }

    func testStaysAtTheNewestRowAsRowsMeasureShorter() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "wide"),
            ]), selecting: 0)
        expectExists(app.text("You said: first one here"))
        // The Processes inspector narrows the transcript, so the wide reply's
        // rows load tall and measure shorter once it closes.
        let processes = app.checkBoxes["processes"]
        processes.click()
        expectExists(app.staticTexts["No Processes"])
        app.session(fixture.sessions[1].id).click()
        expectExists(app.text("Paragraph 30:"), "the wide reply loads beside the inspector")
        processes.click()
        expectAtNewest()
    }

    // The inspector shows one panel at a time. A changed file opens to its
    // diff, which the list scrolls past as one.
    func testChangesTakeThePlaceOfProcesses() throws {
        let lines = (1...80).map { "line \($0)\n" }.joined()
        try launch(Spec(
            workspaces: [WorkspaceSpec(
                name: "alpha", files: ["src/a.txt": lines], committed: ["src/a.txt": "line 1\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello")]), selecting: 0)
        let processes = app.checkBoxes["processes"]
        let changes = app.checkBoxes["changes"]
        processes.click()
        expectExists(app.staticTexts["No Processes"])
        changes.click()
        let file = app.buttons.matching(NSPredicate(format: "label CONTAINS 'a.txt'")).firstMatch
        expectExists(file)
        expectGone(app.staticTexts["No Processes"])
        XCTAssertGreaterThan(file.frame.width, 400, "Changes has a width of its own")
        file.click()
        let diff = app.text("line 80")
        expectExists(diff)
        XCTAssertGreaterThan(diff.frame.height, 600)
        let top = file.frame.minY
        app.scrollViews["Changed files"].scroll(byDeltaX: 0, deltaY: -200)
        eventually("scrolling over a diff scrolls the list") { file.frame.minY < top - 100 }
        processes.click()
        expectExists(app.staticTexts["No Processes"])
        expectGone(file)
        processes.click()
        expectGone(app.staticTexts["No Processes"])
    }
}
