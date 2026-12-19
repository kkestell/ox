import XCTest

// Allowing a tool call from its approval card.
final class PhoneApprovalTests: OxUITestCase {
    func testAllowRunsTheCall() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell echo approved-output")]), selecting: 0)
        let card = app.element("permission-request")
        expectExists(card)
        app.buttons["Allow"].tap()
        expectGone(card)
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
    }
}
