import XCTest

// New-session drafts: their defaults, creating the session with the first
// prompt, and the drafts the sidebar keeps.
final class PhoneNewSessionTests: OxUITestCase {
    func testCreatesASessionWithTheDefaults() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        app.buttons["New Session"].tap()
        expectTitle("New Session")
        expect(app.buttons["draft-workspace"], "label CONTAINS 'alpha'")
        settingsShow("Test Model", "the default model is chosen")
        XCTAssertFalse(app.buttons["draft-worktree"].exists, "a plain folder offers no worktree")
        send("start here now")
        expectExists(app.text("You said: start here now"), "the first prompt runs")
        expectTitle("Titled start here now")
        back()
        expectExists(app.session(labeled: "Titled start here now"), "the new session is listed with its title")
        XCTAssertEqual(try fixture.listing().count, 1)
    }

    // A draft with a prompt leads its workspace in the sidebar, outlasts a
    // relaunch, and goes when discarded.
    func testDraftsAreListedKeptAndDiscarded() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "hello there friend")]))
        app.buttons["New Session"].tap()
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
        try requireClaude()
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")], claude: true))
        app.buttons["New Session"].tap()
        choose("Model", "Haiku")
        settingsShow("Haiku")
        send("/model sonnet")
        expectExists(app.element("composer-error"), "the refusal shows in the composer")
        expect(app.prompt, "value == '/model sonnet'")
        expectTitle("New Session")
        XCTAssertEqual(try fixture.listing().count, 0, "a refused creation makes no session")
    }
}
