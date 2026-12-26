import XCTest

// The session list's workspaces.
final class SidebarTests: OxUITestCase {
    // A heading's name and its New Session button take separate clicks: one
    // closes the workspace, the other starts a draft in it.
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

        activate(app.buttons["New Session in beta"])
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
        openMenu(of: session)
        activate(app.element("Delete Session…"))
        let delete = app.buttons["Delete"].firstMatch
        expectExists(delete)
        expectExists(app.text("You can’t undo this. Files in the workspace stay."))
        activate(delete)
        expectGone(session)
        expectExists(app.session(fixture.sessions[0].id))
    }

    // Changes no session is at list under their workspace, and open.
    func testACheckoutWithUnfinishedWorkShowsItsChanges() throws {
        try launch(Spec(workspaces: [
            WorkspaceSpec(name: "alpha", files: ["notes.md": "Two\n"], committed: ["notes.md": "One\n"])
        ]))
        let checkout = app.element("checkout-alpha")
        expectExists(checkout, "the checkout lists")
        activate(checkout)
        let file = NSPredicate(format: "label CONTAINS 'notes.md'")
        expectExists(app.buttons.matching(file).firstMatch, "the changed file shows")
    }
}
