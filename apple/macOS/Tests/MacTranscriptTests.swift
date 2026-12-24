import XCTest

// The transcript beside the Processes inspector.
final class MacTranscriptTests: UrUITestCase {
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
}
