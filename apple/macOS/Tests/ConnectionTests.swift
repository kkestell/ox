import XCTest

// Losing oxd and getting it back.
final class ConnectionTests: OxUITestCase {
    func testReconnectsWhenOxdComesBack() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "still here after")]), selecting: 0)
        expectExists(app.text("You said: still here after"))
        try fixture.stopDaemon()
        let banner = app.staticTexts["Reconnecting to oxd…"]
        expectExists(banner, "the sidebar says it lost oxd")
        XCTAssertTrue(app.session(fixture.sessions[0].id).exists, "the sessions stay listed")
        try fixture.startDaemon()
        expectGone(banner, "the banner leaves once oxd is back", timeout: 20)
        send("after the restart")
        expectExists(app.text("You said: after the restart"), "the session works again", timeout: 20)
    }
}
