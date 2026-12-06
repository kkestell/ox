import XCTest

// New-session drafts: their defaults, their menus, creating the session with
// the first prompt, and the drafts the sidebar keeps.
final class NewSessionTests: OxUITestCase {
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

    func testChoosesTheWorkspaceAndModel() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        app.buttons["New Session"].tap()
        pick("draft-workspace", "beta")
        expect(app.buttons["draft-workspace"], "label CONTAINS 'beta'")
        choose("Model", "Other Model")
        settingsShow("Other Model")
        send("in beta please")
        expectExists(app.text("You said: in beta please"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        XCTAssertEqual(session["workspace_id"] as? String, fixture.workspaces["beta"]?.id)
        let id = try XCTUnwrap(session["session_id"] as? String)
        XCTAssertEqual(try fixture.settings(id)["model"] as? String, "other-model")
        settingsShow("Other Model", "the session's composer shows its model")
    }

    func testChoosesTheEffortAndPermissionMode() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        app.buttons["New Session"].tap()
        choose("Model", "Deep Model")
        settingsShow("Deep Model")
        choose("Effort", "High")
        settingsShow("High")
        choose("Permission Mode", "Auto")
        send("with my settings")
        expectExists(app.text("You said: with my settings"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        let id = try XCTUnwrap(session["session_id"] as? String)
        let settings = try fixture.settings(id)
        XCTAssertEqual(settings["model"] as? String, "deep-model")
        XCTAssertEqual(settings["effort"] as? String, "high")
        XCTAssertEqual(settings["permission_mode"] as? String, "auto")
    }

    func testAddsAWorkspaceFromTheDraft() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "added", unregistered: true)]))
        let path = try XCTUnwrap(fixture.workspaces["added"]).path
        app.buttons["New Session"].tap()
        pick("draft-workspace", "Add Workspace…")
        addWorkspace(path)
        expect(app.buttons["draft-workspace"], "label CONTAINS 'added'", "the added workspace becomes the draft's")
    }

    func testNewSessionFromAWorkspacesMenu() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        contextMenu(app.workspace(try XCTUnwrap(fixture.workspaces["beta"]).id), "New Session…")
        expect(app.buttons["draft-workspace"], "label CONTAINS 'beta'")
    }

    func testOffersAWorktreeInARepository() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "commit"), WorkspaceSpec(name: "empty", git: "empty")]))
        let repo = try XCTUnwrap(fixture.workspaces["repo"])
        contextMenu(app.workspace(repo.id), "New Session…")
        expect(app.buttons["draft-worktree"], "label CONTAINS 'New Worktree'", "a repository offers a worktree")
        send("in a worktree")
        expectExists(app.text("You said: in a worktree"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        let directory = try XCTUnwrap(session["directory"] as? String)
        XCTAssertNotEqual(directory, repo.path, "the session works in its own worktree")
        back()
        contextMenu(app.workspace(try XCTUnwrap(fixture.workspaces["empty"]).id), "New Session…")
        expect(app.buttons["draft-workspace"], "label CONTAINS 'empty'")
        XCTAssertFalse(app.buttons["draft-worktree"].exists, "a repository without a commit offers no worktree")
    }

    func testWorksLocallyWhenChosen() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "commit")]))
        let path = try XCTUnwrap(fixture.workspaces["repo"]).path
        app.buttons["New Session"].tap()
        pick("draft-worktree", "Work Locally")
        expect(app.buttons["draft-worktree"], "label CONTAINS 'Work Locally'")
        send("right here")
        expectExists(app.text("You said: right here"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        XCTAssertEqual(session["directory"] as? String, path)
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
