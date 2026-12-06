import XCTest

// The transcript beside the Files inspector.
final class MacTranscriptTests: OxUITestCase {
    func testStaysAtTheNewestRowAsRowsMeasureShorter() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["notes.txt": "notes\n"])],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "wide"),
            ]), selecting: 0)
        expectExists(app.text("You said: first one here"))
        // The Files inspector narrows the transcript, so the wide reply's
        // rows load tall and measure shorter once it closes.
        let files = app.checkBoxes["files"]
        files.click()
        expectExists(app.element("file-notes.txt"))
        app.session(fixture.sessions[1].id).click()
        expectExists(app.text("Paragraph 30:"), "the wide reply loads beside the inspector")
        files.click()
        expectAtNewest()
    }
}
