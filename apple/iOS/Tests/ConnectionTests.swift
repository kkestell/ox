import XCTest

// Setting up the connection to the Mac, losing oxd, and getting it back.
final class ConnectionTests: OxUITestCase {
    // The test's simulator starts with no saved connection, and no other
    // test saves one.
    func testSetsUpTheConnection() throws {
        continueAfterFailure = false
        let fixture = try Fixture.start(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        self.fixture = fixture
        addTeardownBlock { @MainActor in fixture.stop() }
        let endpoint = try XCTUnwrap(fixture.endpoint, "run apple/iOS/test.py")
        let colon = try XCTUnwrap(endpoint.lastIndex(of: ":"))
        let app = XCUIApplication()
        app.launch()
        self.app = app
        addTeardownBlock { @MainActor in app.terminate() }
        let setUp = app.buttons["Set Up Connection"]
        expectExists(setUp, "without a connection, the app asks for one")
        setUp.tap()
        let connect = app.buttons["Connect"]
        expectExists(connect)
        XCTAssertFalse(connect.isEnabled, "Connect waits for an address")
        let host = app.textFields["Tailscale name or IP"]
        host.tap()
        host.typeText(String(endpoint[..<colon]))
        let port = app.textFields["Port"]
        port.tap()
        port.typeText(String(endpoint[endpoint.index(after: colon)...]))
        XCTAssertTrue(connect.isEnabled)
        connect.tap()
        expectExists(app.workspace(try XCTUnwrap(fixture.workspaces["alpha"]).id), "the sidebar lists the Mac's workspaces")
    }

    func testReconnectsWhenOxdComesBack() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "still here after")]))
        let row = app.session(fixture.sessions[0].id)
        row.tap()
        expectExists(app.text("You said: still here after"))
        try fixture.stopDaemon()
        let banner = app.staticTexts["Reconnecting to oxd…"]
        expectExists(banner, "the session says it lost oxd")
        back()
        expectExists(banner, "the sidebar says it lost oxd")
        XCTAssertTrue(row.exists, "the sessions stay listed")
        try fixture.startDaemon()
        expectGone(banner, "the banner leaves once oxd is back", timeout: 20)
        row.tap()
        send("after the restart")
        expectExists(app.text("You said: after the restart"), "the session works again", timeout: 20)
    }
}
