import XCTest

// Setting up the connection to the Mac, losing oxd, and getting it back.
final class ConnectionTests: OxUITestCase {
    // The test launches the app without -macEndpoint, whose argument would
    // override the connection the app saves. Its simulator starts with no
    // saved connection, and no other test saves one.
    func testSetsUpAndChangesTheConnection() throws {
        continueAfterFailure = false
        let first = try Fixture.start(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        self.fixture = first
        addTeardownBlock { @MainActor in first.stop() }
        let second = try Fixture.start(Spec(workspaces: [WorkspaceSpec(name: "beta")]))
        addTeardownBlock { @MainActor in second.stop() }
        let current = try XCTUnwrap(first.endpoint, "run apple/iOS/test.py").split(separator: ":").map(String.init)
        let next = try XCTUnwrap(second.endpoint).split(separator: ":").map(String.init)
        let app = XCUIApplication()
        app.launch()
        self.app = app
        addTeardownBlock { @MainActor in app.terminate() }
        let alpha = app.workspace(try XCTUnwrap(first.workspaces["alpha"]).id)
        let setUp = app.buttons["Set Up Connection"]
        expectExists(setUp, "without a connection, the app asks for one")
        setUp.tap()
        let connect = app.buttons["Connect"]
        expectExists(connect)
        XCTAssertFalse(connect.isEnabled, "Connect waits for an address")
        let host = app.textFields["Tailscale name or IP"]
        host.tap()
        host.typeText(current[0])
        let port = app.textFields["Port"]
        port.tap()
        port.typeText(current[1])
        XCTAssertTrue(connect.isEnabled)
        connect.tap()
        expectExists(alpha, "the sidebar lists the Mac's workspaces")

        app.buttons["Connection"].tap()
        expectExists(connect, "the toolbar opens the connection sheet")
        expect(host, "value == %@", current[0])
        expect(port, "value == %@", current[1])
        app.buttons["Cancel"].tap()
        expectGone(connect)
        XCTAssertTrue(alpha.exists, "Cancel keeps the connection")

        app.buttons["Connection"].tap()
        replace(host, with: next[0])
        replace(port, with: next[1])
        connect.tap()
        expectExists(app.workspace(try XCTUnwrap(second.workspaces["beta"]).id), "the sidebar lists the new Mac's workspaces")
        expectGone(alpha, "the old Mac's workspaces leave")
    }

    // replace swaps field's text for text. A tap at the field's trailing edge
    // puts the cursor after its text.
    private func replace(_ field: XCUIElement, with text: String) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        let current = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
        expect(field, "value == %@", text)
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
