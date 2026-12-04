import XCTest

// The new-session draft: its defaults, its menus, and creating the session
// with its first prompt.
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

    // The header's button joins the header's one accessibility element, so
    // the test sees it appear on hover and can't press it.
    func testHoveringAWorkspaceHeaderShowsItsNewSessionButton() throws {
        throw XCTSkip("the pointer left over the header by an earlier test already shows the button")
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        let header = app.workspace(try XCTUnwrap(fixture.workspaces["beta"]).id)
        XCTAssertEqual(header.label, "beta")
        header.hover()
        expect(header, "label == 'beta, New Session in beta'")
    }

    func testNewSessionFromAWorkspacesMenu() throws {
        throw XCTSkip("a header under the pointer joins its button's identifier to its own, so the lookup misses")
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")]))
        contextMenu(app.workspace(try XCTUnwrap(fixture.workspaces["beta"]).id), "New Session…")
        expectExists(app.menuButton("draft-workspace", "beta"))
    }

    func testOffersAWorktreeInARepository() throws {
        let fixture = try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "commit")]))
        let path = try XCTUnwrap(fixture.workspaces["repo"]).path
        app.typeKey("n", modifierFlags: .command)
        expectExists(app.menuButton("draft-worktree", "New Worktree"), "a repository offers a worktree")
        send("in a worktree")
        expectExists(app.text("You said: in a worktree"))
        let session = try XCTUnwrap(try fixture.listing().values.first)
        let directory = try XCTUnwrap(session["directory"] as? String)
        XCTAssertNotEqual(directory, path, "the session works in its own worktree")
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

    func testAFailedCreationKeepsThePrompt() throws {
        try launch(Spec(workspaces: [WorkspaceSpec(name: "repo", git: "empty")]))
        app.typeKey("n", modifierFlags: .command)
        expectExists(app.element("draft-worktree"))
        send("keep this text")
        expectExists(app.element("composer-error"), "the refusal shows in the composer")
        expect(app.prompt, "value == 'keep this text'")
        expect(app.window, "title == 'New Session'")
    }
}
