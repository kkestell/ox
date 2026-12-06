import XCTest

// New-session drafts: their defaults, their menus, creating the session with
// the first prompt, and the drafts the sidebar keeps.
final class NewSessionTests: OxUITestCase {
    func testCreatesASessionWithTheDefaults() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        app.typeKey("n", modifierFlags: .command)
        expect(app.window, "title == 'New Session'")
        expectExists(app.menuButton("draft-workspace", "alpha"))
        XCTAssertTrue(app.menuButton("composer-settings", "Test Model").exists, "the default model is chosen")
        XCTAssertFalse(app.element("draft-worktree").exists, "a plain folder offers no worktree")
        send("start here now")
        expectExists(app.text("You said: start here now"), "the first prompt runs")
        let row = app.session(labeled: "Titled start here now")
        expectExists(row, "the new session is listed with its title")
        expect(app.window, "title == 'Titled start here now'")
        XCTAssertEqual(try fixture.listing().count, 1)
    }

    func testChoosesTheWorkspaceAndModel() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        menu("File", "New Session…")
        let workspace = app.menuButton("draft-workspace", "alpha")
        expectExists(workspace)
        workspace.click()
        app.menuItems["beta"].click()
        expectExists(app.menuButton("draft-workspace", "beta"))
        choose("Model", "Other Model")
        expectExists(app.menuButton("composer-settings", "Other Model"))
        send("in beta please")
        expectExists(app.text("You said: in beta please"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        XCTAssertEqual(session["workspace_id"] as? String, fixture.workspaces["beta"]?.id)
        let id = try XCTUnwrap(session["session_id"] as? String)
        XCTAssertEqual(try fixture.settings(id)["model"] as? String, "other-model")
        expectExists(app.menuButton("composer-settings", "Other Model"), "the session's composer shows its model")
    }

    func testChoosesTheEffortAndPermissionMode() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        app.typeKey("n", modifierFlags: .command)
        choose("Model", "Deep Model")
        expectExists(app.menuButton("composer-settings", "Deep Model"))
        choose("Effort", "High")
        expectExists(app.menuButton("composer-settings", "High"))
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
        app.typeKey("n", modifierFlags: .command)
        let workspace = app.menuButton("draft-workspace", "alpha")
        expectExists(workspace)
        workspace.click()
        app.windows.menuItems["Add Workspace…"].click()
        let open = app.dialogButton("Open")
        XCTAssertTrue(onScreen(open, "the folder panel opens").exists)
        app.typeKey("g", modifierFlags: [.command, .shift])
        app.typeText(path + "\r")
        onScreen(open).click()
        expectOffScreen(open)
        expectExists(app.menuButton("draft-workspace", "added"), "the added workspace becomes the draft's")
    }

    func testNewSessionFromAWorkspacesMenu() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        contextMenu(app.workspace(try XCTUnwrap(fixture.workspaces["beta"]).id), "New Session…")
        expectExists(app.menuButton("draft-workspace", "beta"))
    }

    func testOffersAWorktreeInARepository() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "commit"), WorkspaceSpec(name: "empty", git: "empty")]))
        let repo = try XCTUnwrap(fixture.workspaces["repo"])
        let path = repo.path
        contextMenu(app.workspace(repo.id), "New Session…")
        expectExists(app.menuButton("draft-worktree", "New Worktree"), "a repository offers a worktree")
        send("in a worktree")
        expectExists(app.text("You said: in a worktree"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        let directory = try XCTUnwrap(session["directory"] as? String)
        XCTAssertNotEqual(directory, path, "the session works in its own worktree")
        contextMenu(app.workspace(try XCTUnwrap(fixture.workspaces["empty"]).id), "New Session…")
        expectExists(app.menuButton("draft-workspace", "empty"))
        XCTAssertFalse(app.element("draft-worktree").exists, "a repository without a commit offers no worktree")
    }

    func testWorksLocallyWhenChosen() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "commit")]))
        let path = try XCTUnwrap(fixture.workspaces["repo"]).path
        app.typeKey("n", modifierFlags: .command)
        let worktree = app.menuButton("draft-worktree", "New Worktree")
        expectExists(worktree)
        worktree.click()
        app.menuItems["Work Locally"].click()
        expectExists(app.menuButton("draft-worktree", "Work Locally"))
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
        let session = app.session(fixture.sessions[0].id)
        app.typeKey("n", modifierFlags: .command)
        expect(app.window, "title == 'New Session'")
        type("first idea")
        let draft = app.draft(labeled: "first idea")
        expectExists(draft, "typing lists the draft")
        XCTAssertLessThan(draft.frame.minY, session.frame.minY, "the draft leads its workspace")
        session.click()
        expect(app.window, "title == 'Titled hello there friend'")
        XCTAssertTrue(draft.exists, "leaving the draft keeps it")
        app.terminate()
        try open()
        let kept = app.draft(labeled: "first idea")
        expectExists(kept, "the draft outlasts a relaunch")
        kept.click()
        expect(app.prompt, "value == 'first idea'")
        contextMenu(kept, "Discard Draft")
        expectGone(kept)
        expectGone(app.prompt, "the discarded draft's composer closes")
    }

    func testAFailedCreationKeepsThePrompt() throws {
        try requireClaude()
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")], claude: true))
        app.typeKey("n", modifierFlags: .command)
        choose("Model", "Haiku")
        expectExists(app.menuButton("composer-settings", "Haiku"))
        send("/model sonnet")
        expectExists(app.element("composer-error"), "the refusal shows in the composer")
        expect(app.prompt, "value == '/model sonnet'")
        expect(app.window, "title == 'New Session'")
        XCTAssertEqual(try fixture.listing().count, 0, "a refused creation makes no session")
    }
}
