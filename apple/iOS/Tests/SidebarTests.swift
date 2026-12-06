import XCTest

// The sidebar: its sections, workspaces, sessions and their states, and each
// session's actions.
final class SidebarTests: OxUITestCase {
    func testListsWorkspacesAndSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "hello there friend")]))
        let alpha = try XCTUnwrap(fixture.workspaces["alpha"])
        let beta = try XCTUnwrap(fixture.workspaces["beta"])
        let listed = app.session(fixture.sessions[0].id)
        expectExists(listed, "Workspaces, shown first, lists the session")
        XCTAssertEqual(app.workspace(alpha.id).label, "alpha")
        XCTAssertEqual(app.workspace(beta.id).label, "beta")
        XCTAssertEqual(listed.label, "Titled hello there friend")
        let alphaFrame = app.workspace(alpha.id).frame, betaFrame = app.workspace(beta.id).frame
        XCTAssertTrue(
            listed.frame.minY > alphaFrame.minY && listed.frame.minY < betaFrame.minY,
            "the session is listed under its workspace")
    }

    // Workspaces and Active open and close a workspace together, and a closed
    // workspace hides all its sessions. One with no session has nothing to
    // close. Active leaves out an unpinned parked session with nothing active
    // beneath it, and the parked child of a session it lists.
    func testWorkspacesOpenAndClose() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "empty")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "child Helper"),
                SessionSpec(workspace: "alpha", prompt: "let me sleep"),
            ]))
        let workspace = app.workspace(try XCTUnwrap(fixture.workspaces["alpha"]).id)
        let empty = app.workspace(try XCTUnwrap(fixture.workspaces["empty"]).id)
        let awake = app.session(fixture.sessions[0].id), asleep = app.session(fixture.sessions[1].id)
        let helper = app.session(labeled: "Helper")
        expectExists(asleep)
        expectExists(helper, timeout: 20)
        XCTAssertEqual(empty.value as? String, "", "a workspace with no session can't close")
        XCTAssertEqual(workspace.value as? String, "Expanded")
        // oxd parks every session when it restarts.
        try fixture.stopDaemon()
        try fixture.startDaemon()
        expect(asleep, "value BEGINSWITH 'Parked'", timeout: 20)
        XCTAssertEqual(workspace.value as? String, "Expanded", "the workspace stays open across the restart")
        awake.tap()
        type("good morning")
        submit()
        waitForTurn()
        back()
        expect(awake, "value BEGINSWITH 'Idle'")
        section("Active").tap()
        expectGone(asleep, "Active leaves out a parked session")
        expectGone(helper, "and the parked child of a session it lists")
        XCTAssertTrue(awake.exists, "Active lists a session that is not parked")
        workspace.tap()
        expect(workspace, "value == 'Collapsed'")
        expectGone(awake, "closing the workspace hides all its sessions")
        section("Workspaces").tap()
        expect(workspace, "value == 'Collapsed'")
        XCTAssertFalse(awake.exists, "the workspace is closed under Workspaces too")
        XCTAssertFalse(asleep.exists)
        XCTAssertFalse(helper.exists)
        workspace.tap()
        expectExists(asleep, "opening it shows its sessions again")
        expectExists(helper)
        expectExists(awake)
    }

    func testChildSessionsOpenAndClose() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Helper")]))
        let child = app.session(labeled: "Helper")
        expectExists(child, "a child shows open under Workspaces", timeout: 20)
        let chevron = app.element("family-\(fixture.sessions[0].id)")
        expect(chevron, "label == 'Hide Child Sessions'")
        chevron.tap()
        expectGone(child, "closing the parent hides its child")
        XCTAssertFalse(app.prompt.exists, "the chevron does not open the parent")
        chevron.tap()
        expectExists(child, "opening the parent shows its child again")
    }

    func testPinnedSessionsComeFirst() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "second one here", pinned: true),
                SessionSpec(workspace: "alpha", prompt: "third one here"),
            ]))
        let pinned = app.session(fixture.sessions[1].id)
        expectExists(pinned)
        for other in [fixture.sessions[0], fixture.sessions[2]] {
            XCTAssertLessThan(pinned.frame.minY, app.session(other.id).frame.minY, "the pinned session leads")
        }
    }

    func testPinAndUnpin() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "second one here"),
            ]))
        let a = app.session(fixture.sessions[0].id), b = app.session(fixture.sessions[1].id)
        expectExists(a)
        let (top, bottom) = a.frame.minY < b.frame.minY ? (a, b) : (b, a)
        contextMenu(bottom, "Pin")
        eventually("the pinned session moves first") { bottom.frame.minY < top.frame.minY }
        // The context menu offers the other action once the first is done.
        contextMenu(bottom, "Unpin")
        eventually("the unpinned session moves back") { bottom.frame.minY > top.frame.minY }
    }

    func testArchiveAndUnarchive() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "archive me now")]))
        let row = app.session(fixture.sessions[0].id)
        contextMenu(row, "Archive")
        expectGone(row, "Workspaces leaves out the archived session")
        section("Archived").tap()
        expectExists(row, "Archived lists the archived session")
        row.tap()
        let unarchive = app.buttons["unarchive"]
        expectExists(unarchive, "an archived session offers Unarchive")
        unarchive.tap()
        expectGone(unarchive)
        expectExists(app.prompt, "the composer returns")
    }

    func testArchivingADirtyWorktreeAsksToDiscardTheWork() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", git: "commit")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "keep my work", worktree: true, dirty: true)]))
        let session = fixture.sessions[0]
        contextMenu(app.session(session.id), "Archive")
        expectExists(app.text("Archive “\(session.label)” anyway?"), "a dirty worktree asks first")
        XCTAssertTrue(app.text("The worktree has uncommitted changes.").exists, "the question gives the reason")
        let archive = app.buttons.matching(named("Archive"))
        onScreen(archive).tap()
        expectOffScreen(archive)
        eventually("confirming archives the session") {
            (try? fixture.listing()[session.id]?["archived"] as? Bool) == true
        }
    }

    func testDismissingTheDirtyWorktreeQuestionKeepsTheSession() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", git: "commit")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "keep my work", worktree: true, dirty: true)]))
        let session = fixture.sessions[0]
        let row = app.session(session.id)
        contextMenu(row, "Archive")
        let question = app.text("Archive “\(session.label)” anyway?")
        expectExists(question, "a dirty worktree asks first")
        tapOutside()
        expectGone(question)
        XCTAssertNil(try fixture.listing()[session.id]?["archived"], "dismissing the question leaves the session unarchived")
        XCTAssertTrue(openContextMenu(row, "Archive").isEnabled, "the session can still be archived")
        tapOutside()
    }

    func testDeleteAsksFirst() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "delete me now")]))
        let row = app.session(fixture.sessions[0].id)
        contextMenu(row, "Delete…")
        let question = app.text("Delete “Titled delete me now”?")
        expectExists(question, "deleting asks first")
        tapOutside()
        expectGone(question)
        XCTAssertTrue(row.exists, "dismissing the question keeps the session")
        contextMenu(row, "Delete…")
        expectExists(question)
        onScreen(app.buttons.matching(named("Delete"))).tap()
        expectGone(row, "Delete removes the session")
    }

    func testChildrenFollowTheirParent() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "child Helper")]))
        let parent = app.session(fixture.sessions[0].id)
        let child = app.session(labeled: "Helper")
        expectExists(child, "the child shows", timeout: 20)
        XCTAssertGreaterThan(child.frame.minY, parent.frame.minY, "the child follows its parent")
        // Each row's cell spans the list's width; its title shows the indent.
        XCTAssertGreaterThan(
            child.staticTexts.firstMatch.frame.minX, parent.staticTexts.firstMatch.frame.minX, "the child is indented")
    }

    func testRemoveWorkspaceOnlyWithoutSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "busy"), WorkspaceSpec(name: "empty")],
            sessions: [SessionSpec(workspace: "busy", prompt: "keep me here")]))
        let busy = app.workspace(try XCTUnwrap(fixture.workspaces["busy"]).id)
        let empty = app.workspace(try XCTUnwrap(fixture.workspaces["empty"]).id)
        expectExists(empty)
        XCTAssertFalse(openContextMenu(busy, "Remove Workspace…").isEnabled, "a workspace with sessions can't be removed")
        tapOutside()
        contextMenu(empty, "Remove Workspace…")
        expectExists(app.text("Remove “empty”?"), "removing asks first")
        onScreen(app.buttons.matching(named("Remove"))).tap()
        expectGone(empty, "Remove removes the workspace")
        XCTAssertTrue(busy.exists)
    }

    func testAddWorkspace() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "added", unregistered: true)]))
        let path = try XCTUnwrap(fixture.workspaces["added"]).path
        let add = app.buttons["Add Workspace"]
        expect(add, "enabled == true")
        add.tap()
        addWorkspace(path)
        expectExists(app.workspace(named: "added"), "the sidebar lists the new workspace")
    }
}
