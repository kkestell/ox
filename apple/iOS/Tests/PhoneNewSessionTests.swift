import XCTest

// New-session drafts: where they start, their defaults, creating the session
// with the first prompt, and the drafts the sidebar keeps.
final class PhoneNewSessionTests: UrUITestCase {
    func testCreatesASessionWithTheDefaults() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        let alpha = URL(filePath: try XCTUnwrap(fixture.workspaces["alpha"]).id)
        // The folder alpha is in, named work.
        addWorkspace(alpha.deletingLastPathComponent().path())
        expectTitle("New Session")
        expect(app.buttons["draft-workspace"], "label CONTAINS 'work'")
        modelShows("Test Model", "the default model is chosen")
        send("start here now")
        expectExists(app.text("You said: start here now"), "the first prompt runs")
        expectTitle("start here now")
        back()
        expectExists(app.session(labeled: "start here now"), "the new session is listed with its title")
    }

    // A draft with a prompt leads its workspace in the sidebar, outlasts a
    // relaunch, and goes when discarded.
    func testDraftsAreListedKeptAndDiscarded() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "hello there friend")]))
        app.buttons["New Session in alpha"].tap()
        expectTitle("New Session")
        type("first idea")
        back()
        let draft = app.draft(labeled: "first idea")
        expectExists(draft, "typing lists the draft")
        XCTAssertLessThan(draft.frame.minY, app.session(fixture.sessions[0].id).frame.minY, "the draft leads its workspace")
        app.terminate()
        try open()
        let kept = app.draft(labeled: "first idea")
        expectExists(kept, "the draft outlasts a relaunch")
        kept.tap()
        expectTitle("New Session")
        expect(app.prompt, "value == 'first idea'")
        back()
        contextMenu(kept, "Discard Draft")
        expectGone(kept)
    }

    func testAFailedCreationKeepsThePrompt() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        // The simulator's files are the Mac's.
        try FileManager.default.removeItem(atPath: try XCTUnwrap(fixture.workspaces["alpha"]).id)
        app.buttons["New Session in alpha"].tap()
        chooseModel("Other Model")
        modelShows("Other Model")
        send("start here now")
        expectExists(app.element("composer-error"), "the refusal shows in the composer")
        expect(app.prompt, "value == 'start here now'")
        expectTitle("New Session")
    }
}
