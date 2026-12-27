import XCTest

// The computers the iPhone is paired with, and where it reaches them.
final class PhoneConnectionTests: OxUITestCase {
    func testChangesTheConnection() throws {
        continueAfterFailure = false
        let first = try Fixture.start(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        self.fixture = first
        addTeardownBlock { @MainActor in first.stop() }
        let second = try Fixture.start(Spec(
            workspaces: [WorkspaceSpec(name: "beta")], sessions: [SessionSpec(workspace: "beta", prompt: "Hello.")]))
        addTeardownBlock { @MainActor in second.stop() }
        let current = try XCTUnwrap(URLComponents(string: try XCTUnwrap(first.pairing, "run make test-ios")))
        let other = try XCTUnwrap(URLComponents(string: try XCTUnwrap(second.pairing)))
        let (currentHost, currentPort) = (try XCTUnwrap(current.host), String(try XCTUnwrap(current.port)))
        try open()
        let alpha = app.workspace(try XCTUnwrap(first.workspaces["alpha"]).id)

        openConnection()
        let connect = app.buttons["Save"]
        expectExists(connect, "the settings have the connection")
        let host = app.textFields["Host name or IP"]
        let port = app.textFields["Port"]
        expect(host, "value == %@", currentHost)
        expect(port, "value == %@", currentPort)
        replace(port, with: "")
        XCTAssertFalse(connect.isEnabled, "Save waits for a port")
        app.navigationBars["Connection"].buttons.firstMatch.tap()
        expectGone(connect)
        app.buttons["Close"].tap()
        XCTAssertTrue(alpha.exists, "going back keeps the connection")

        // The other computer has a pairing of its own, so it turns this
        // iPhone away.
        openConnection()
        replace(port, with: String(try XCTUnwrap(other.port)))
        connect.tap()
        let unpaired = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'not paired with the computer'"))
        expectExists(unpaired.firstMatch, "a computer the iPhone is not paired with refuses it")
        expectGone(alpha, "the first computer's workspaces leave")

        openConnection()
        replace(port, with: currentPort)
        connect.tap()
        expectExists(alpha, "the sidebar lists the paired computer's workspaces again")
    }

    func testSwitchesRenamesAndRemovesComputers() throws {
        continueAfterFailure = false
        let first = try Fixture.start(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        addTeardownBlock { @MainActor in first.stop() }
        let second = try Fixture.start(Spec(workspaces: [WorkspaceSpec(name: "beta")]))
        addTeardownBlock { @MainActor in second.stop() }
        // Two addresses of the host tell the computers apart.
        let near = try XCTUnwrap(first.pairing, "run make test-ios")
        let far = try XCTUnwrap(second.pairing).replacingOccurrences(of: "127.0.0.1", with: "localhost")
        app = XCUIApplication()
        app.launchArguments = ["-pairing", "\(near) \(far)"]
        app.launch()
        addTeardownBlock { @MainActor in self.app.terminate() }
        let alpha = app.workspace(try XCTUnwrap(first.workspaces["alpha"]).id)
        let beta = app.workspace(try XCTUnwrap(second.workspaces["beta"]).id)

        let menu = app.buttons["computer"]
        expectExists(alpha, "the first computer shows")
        expect(menu, "label CONTAINS '127.0.0.1'")
        show("localhost", from: menu)
        expectExists(beta, "the second computer's workspaces show")
        expectGone(alpha, "the first computer's leave")

        openConnection()
        // Its placeholder is what the computer is called without a name.
        let name = app.textFields.matching(NSPredicate(format: "placeholderValue == 'localhost'")).firstMatch
        expectExists(name)
        name.tap()
        name.typeText("Studio")
        app.buttons["Save"].tap()
        expect(menu, "label CONTAINS 'Studio'")

        app.terminate()
        app.launch()
        expectExists(beta, "a launch shows the computer shown last")
        openConnection()
        app.buttons["Remove Computer…"].tap()
        let remove = app.buttons["Remove"]
        expectExists(remove)
        remove.tap()
        expectExists(alpha, "the computer left shows")
        expect(menu, "label CONTAINS '127.0.0.1'")
    }

    private func show(_ computer: String, from menu: XCUIElement) {
        menu.tap()
        let item = app.buttons[computer]
        expectExists(item)
        item.tap()
    }

    private func openConnection() {
        app.buttons["Settings"].tap()
        let connection = app.buttons["Connection"]
        expectExists(connection)
        connection.tap()
    }

    // replace swaps field's text for text. A tap at the field's trailing edge
    // puts the cursor after its text.
    private func replace(_ field: XCUIElement, with text: String) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        let current = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
        if !text.isEmpty { expect(field, "value == %@", text) }
    }
}
