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
        let banner = app.staticTexts["Reconnecting to oxd…"]
        expectExists(banner)
        try fixture.startDaemon()
        expectGone(banner, timeout: 20)
        XCTAssertEqual(workspace.value as? String, "Expanded", "the workspace stays open across the restart")
        XCTAssertTrue(asleep.exists, "the parked session stays listed")
        awake.click()
        type("good morning")
        expect(app.action, "enabled == true")
        submit()
        expectExists(app.text("You said: good morning"), timeout: 20)
        waitForTurn()
        app.section("Active").click()
        expectGone(asleep, "Active leaves out a parked session")
        expectGone(helper, "and the parked child of a session it lists")
        XCTAssertTrue(awake.exists, "Active lists a session that is not parked")
        workspace.click()
        expect(workspace, "value == 'Collapsed'")
        expectGone(awake, "closing the workspace hides all its sessions")
        app.section("Workspaces").click()
        expect(workspace, "value == 'Collapsed'")
        XCTAssertFalse(awake.exists, "the workspace is closed under Workspaces too")
        XCTAssertFalse(asleep.exists)
        XCTAssertFalse(helper.exists)
        workspace.click()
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
        chevron.click()
        expectGone(child, "closing the parent hides its child")
        XCTAssertFalse(app.prompt.exists, "the chevron does not open the parent")
        chevron.click()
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
        let unpin = openContextMenu(bottom, "Unpin")
        app.typeKey(.escape, modifierFlags: [])
        XCTAssertTrue(unpin.waitForNonExistence(timeout: 5))
        bottom.click()
        menu("Session", "Unpin")
        eventually("the unpinned session moves back") { bottom.frame.minY > top.frame.minY }
    }

    func testArchiveAndUnarchive() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "archive me now")]))
        let id = fixture.sessions[0].id
        let row = app.session(id)
        expectExists(row)
        row.click()
        expectExists(app.prompt)
        app.typeKey("a", modifierFlags: [.command, .control])
        let unarchive = app.buttons["unarchive"]
        expectExists(unarchive, "an archived session offers Unarchive")
        let attach = app.buttons["attach"]
        XCTAssertFalse(attach.isEnabled, "an archived session's composer is read-only")
        app.section("Archived").click()
        expectExists(row, "Archived lists the archived session")
        unarchive.click()
        expectGone(unarchive)
        expect(attach, "enabled == true")
    }

    func testArchivingADirtyWorktreeAsksToDiscardTheWork() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", git: "commit")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "keep my work", worktree: true, dirty: true)]))
        let session = fixture.sessions[0]
        let row = app.session(session.id)
        expectExists(row)
        contextMenu(row, "Archive")
        expectExists(app.text("Archive “\(session.label)” anyway?"), "a dirty worktree asks first")
        XCTAssertTrue(app.text("The worktree has uncommitted changes.").exists, "the question gives the reason")
        let archive = app.dialogButton("Archive")
        onScreen(archive).click()
        expectOffScreen(archive)
        eventually("confirming archives the session") {
            (try? fixture.listing()[session.id]?["archived"] as? Bool) == true
        }
    }

    func testCancelingTheDirtyWorktreeQuestionKeepsTheSession() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", git: "commit")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "keep my work", worktree: true, dirty: true)]))
        let session = fixture.sessions[0]
        let row = app.session(session.id)
        expectExists(row)
        contextMenu(row, "Archive")
        let cancel = app.dialogButton("Cancel")
        onScreen(cancel, "a dirty worktree asks first").click()
        expectOffScreen(cancel)
        XCTAssertNil(try fixture.listing()[session.id]?["archived"], "Cancel leaves the session unarchived")
        let archive = openContextMenu(row, "Archive")
        XCTAssertTrue(archive.isEnabled, "the session can still be archived")
        app.typeKey(.escape, modifierFlags: [])
    }

    func testDeleteAsksFirst() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "delete me now")]))
        let row = app.session(fixture.sessions[0].id)
        expectExists(row)
        contextMenu(row, "Delete…")
        let cancel = app.dialogButton("Cancel")
        onScreen(cancel, "deleting asks first").click()
        expectOffScreen(cancel)
        XCTAssertTrue(row.exists, "Cancel keeps the session")
        contextMenu(row, "Delete…")
        XCTAssertTrue(app.text("Delete “Titled delete me now”?").waitForExistence(timeout: 5))
        onScreen(app.dialogButton("Delete")).click()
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
        XCTAssertGreaterThan(child.frame.minX, parent.frame.minX, "the child is indented")
    }

    func testPreviousAndNextSession() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "second one here"),
            ]))
        let first = fixture.sessions[0], second = fixture.sessions[1]
        let top = app.session(first.id).frame.minY < app.session(second.id).frame.minY ? first : second
        let bottom = top.id == first.id ? second : first
        app.session(top.id).click()
        expect(app.window, "title == %@", top.label)
        app.typeKey("]", modifierFlags: [.command, .shift])
        expect(app.window, "title == %@", bottom.label)
        app.typeKey("[", modifierFlags: [.command, .shift])
        expect(app.window, "title == %@", top.label)
    }

    func testRemoveWorkspaceOnlyWithoutSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "busy"), WorkspaceSpec(name: "empty")],
            sessions: [SessionSpec(workspace: "busy", prompt: "keep me here")]))
        let busy = app.workspace(try XCTUnwrap(fixture.workspaces["busy"]).id)
        let empty = app.workspace(try XCTUnwrap(fixture.workspaces["empty"]).id)
        expectExists(empty)
        let remove = openContextMenu(busy, "Remove Workspace…")
        XCTAssertFalse(remove.isEnabled, "a workspace with sessions can't be removed")
        app.typeKey(.escape, modifierFlags: [])
        contextMenu(empty, "Remove Workspace…")
        XCTAssertTrue(app.text("Remove “empty”?").waitForExistence(timeout: 5), "removing asks first")
        onScreen(app.dialogButton("Remove")).click()
        expectGone(empty, "Remove removes the workspace")
        XCTAssertTrue(busy.exists)
    }

    func testAddWorkspace() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "added", unregistered: true)]))
        let path = try XCTUnwrap(fixture.workspaces["added"]).path
        menu("File", "Add Workspace…")
        let open = app.dialogButton("Open")
        XCTAssertTrue(onScreen(open, "the folder panel opens").exists)
        app.typeKey("g", modifierFlags: [.command, .shift])
        app.typeText(path + "\r")
        onScreen(open).click()
        expectOffScreen(open)
        expectExists(app.workspace(named: "added"), "the sidebar lists the new workspace")
    }
}
