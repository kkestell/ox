import XCTest

final class PhoneFindTests: OxUITestCase {
    // The keyboard comes up over the end, where the match is. A text behind it
    // still counts as hittable.
    func testFindOpensAgainAtAMatchAtTheEnd() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "items 150")]), selecting: 0)
        let id = fixture.sessions[0].id
        try fixture.send("Hello there.", to: id)
        try fixture.waitIdle(id)
        let reply = app.transcript.text("You said: Hello there.")
        func expectReplyAboveTheBar() {
            expectFindCount("1 of 2")
            expectExists(app.keyboards.firstMatch)
            eventually("the reply is above the find bar") {
                reply.exists && reply.frame.maxY <= app.searchFields.firstMatch.frame.minY
            }
        }
        startFind()
        app.typeText("hello there")
        expectReplyAboveTheBar()
        endFind()
        startFind()
        expectReplyAboveTheBar()
    }
}
