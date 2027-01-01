import XCTest

// Searching the sessions, and opening what the search finds.
final class SearchTests: OxUITestCase {
    // oxd sends a session's newest 100 entries, so the app reads back to an
    // older match.
    func testAnOldPassageOpensInViewAndTheResultsStay() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "Hello there."),
                SessionSpec(workspace: "alpha", prompt: "second one here"),
            ]))
        let id = fixture.sessions[0].id
        try fixture.send("items 150", to: id)
        try fixture.waitIdle(id)
        search("SAID you")
        let result = app.element("result-\(id)")
        expectExists(result, "the reply has both words")
        expectExists(app.element("result-\(fixture.sessions[1].id)"))
        activate(result)
        let found = app.transcript.text("You said: Hello there.")
        eventually("the passage is in view") { found.exists && found.isHittable }
        expectExists(app.buttons["Scroll to Bottom"], "the view rests there")
        showSidebar()
        expectExists(result, "the results stay")
        closeSearch()
        expectExists(app.session(id), "the sessions are back")
    }
}
