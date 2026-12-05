import XCTest

// Tool approvals: the card in the composer, its answers, and the tool call
// it leaves in the transcript.
final class ApprovalTests: OxUITestCase {
    @discardableResult
    private func launchWaiting() throws -> Fixture {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shell echo approved-output")]), selecting: 0)
    }

    func testDenyStopsTheCall() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        app.buttons["Deny"].click()
        expectGone(card)
        expectExists(app.prompt)
        expectExists(app.text("Finished:"), "the turn goes on without the call", timeout: 20)
        XCTAssertFalse(app.text("Finished: Exit code: 0").exists, "the command never ran")
    }

    func testAReplyDeniesWithIt() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        let reply = app.textFields["permission-reply"]
        reply.click()
        reply.typeText("try something else\r")
        expectGone(card)
        expectExists(app.text("try something else"), "the reply reaches the model", timeout: 20)
        XCTAssertFalse(app.text("Finished: Exit code: 0").exists)
    }

    func testCommandReturnAllows() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        app.typeKey(.return, modifierFlags: .command)
        expectGone(card)
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
    }

    func testCommandDDenies() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        app.typeKey("d", modifierFlags: .command)
        expectGone(card)
        expectExists(app.text("Finished:"), timeout: 20)
        XCTAssertFalse(app.text("Finished: Exit code: 0").exists)
    }

    func testAnsweringOneApprovalBringsTheNext() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "shells first second")]), selecting: 0)
        let card = app.element("permission-request")
        expectExists(card.text("echo first"), "the first call asks")
        XCTAssertFalse(card.text("echo second").exists, "the second call waits its turn")
        app.buttons["Deny"].click()
        expectExists(card.text("echo second"), "the second call asks once the first is answered")
        app.buttons["Allow"].click()
        expectGone(card)
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
        let calls = app.rows("tool")
        expect(calls.element(boundBy: 1), "exists == true")
        calls.element(boundBy: 0).buttons.firstMatch.click()
        expectExists(app.text("The user denied this command"), "the first call was denied")
        calls.element(boundBy: 1).buttons.firstMatch.click()
        expectExists(app.shellOutput, "the second call ran")
    }

    func testSessionMenuAllows() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        menu("Session", "Allow")
        expectGone(card)
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
    }

    func testSessionMenuDenies() throws {
        try launchWaiting()
        let card = app.element("permission-request")
        expectExists(card)
        menu("Session", "Deny")
        expectGone(card)
        expectExists(app.text("Finished:"), timeout: 20)
        XCTAssertFalse(app.text("Finished: Exit code: 0").exists, "the command never ran")
    }

    func testAnApprovalSurvivesARelaunch() throws {
        let fixture = try launchWaiting()
        expectExists(app.element("permission-request"))
        app.terminate()
        try open(select: fixture.sessions[0].id)
        expectExists(app.element("permission-request"), "the approval still waits")
        app.buttons["Allow"].click()
        expectExists(app.text("Finished: Exit code: 0"), timeout: 20)
    }
}
