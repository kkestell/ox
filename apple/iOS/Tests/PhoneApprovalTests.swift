import XCTest

// Allowing a tool call from its approval card.
final class PhoneApprovalTests: UrUITestCase {
    func testAllowRunsTheCall() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell Print approved output: echo approved-output")]), selecting: 0)
        let card = app.element("permission-request")
        expectExists(card)
        app.buttons["Allow"].tap()
        expectGone(card)
        // The stand-in model answers the call's result with "Finished:".
        expectExists(app.text("Finished:"), timeout: 20)
    }
}
