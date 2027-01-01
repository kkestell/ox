import XCTest

// Finding text in the conversation.
final class FindTests: OxUITestCase {
    // oxd sends a session's newest 100 entries, so the app reads back to an
    // older match.
    func testFindGoesFromTheNewestMatchToOlderOnesAndBack() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "Hello there.")]), selecting: 0)
        let id = fixture.sessions[0].id
        try fixture.send("items 150", to: id)
        try fixture.waitIdle(id)
        expectAtNewest()
        startFind()
        app.typeText("hello THERE")
        expectFindCount("1 of 2")
        let reply = app.transcript.text("You said: Hello there.")
        eventually("the reply is in view") { reply.exists && reply.isHittable }
        findNext()
        expectFindCount("2 of 2")
        let prompt = app.transcript.text("Hello there.")
        eventually("the prompt is in view") { prompt.exists && prompt.isHittable }
        findNext()
        expectFindCount("1 of 2")
        app.typeText("x")
        expectFindCount(nothingFound)
        endFind()
        expectExists(app.prompt)
    }
}
