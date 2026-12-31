import XCTest

// The session list's workspaces.
final class SidebarTests: OxUITestCase {
    // A click on a heading closes its workspace, and its menu starts a draft
    // in it.
    func testAHeadingTogglesItsWorkspaceAndStartsSessionsInIt() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha"), WorkspaceSpec(name: "beta")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "beta", prompt: "second one here"),
            ]))
        let beta = app.workspace(try XCTUnwrap(fixture.workspaces["beta"]).id)
        let session = app.session(fixture.sessions[1].id)
        expectExists(session)
        activate(beta)
        expectGone(session, "the heading closes its workspace")
        expectExists(app.session(fixture.sessions[0].id), "the other workspace stays open")
        activate(beta)
        expectExists(session, "the heading opens its workspace again")

        choose("New Session", fromMenuOf: beta)
        // The menu that names the workspace is one element on iPhone, and one
        // for each part of its label on the Mac.
        let choice = NSPredicate(
            format: "identifier == 'draft-workspace' AND (label CONTAINS 'beta' OR title CONTAINS 'beta')")
        expectExists(app.descendants(matching: .any).matching(choice).firstMatch, "the draft is in beta")
        showSidebar()
        expectExists(session, "starting a session leaves the workspace open")
    }

    func testASessionIsDeletedOnceConfirmed() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "keep this"),
                SessionSpec(workspace: "alpha", prompt: "delete this"),
            ]))
        let session = app.session(fixture.sessions[1].id)
        expectExists(session)
        choose("Delete Session…", fromMenuOf: session)
        let delete = app.buttons["Delete"].firstMatch
        expectExists(delete)
        expectExists(app.text("You can’t undo this. Files in the workspace stay."))
        activate(delete)
        expectGone(session)
        expectExists(app.session(fixture.sessions[0].id))
    }
}
