import XCTest

// The transcript beside the inspector, and what the inspector shows.
final class MacTranscriptTests: OxUITestCase {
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
