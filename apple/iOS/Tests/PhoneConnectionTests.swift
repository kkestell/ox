import XCTest

// Changing where the iPhone reaches the Mac it is paired with.
final class PhoneConnectionTests: UrUITestCase {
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
        let connect = app.buttons["Connect"]
        expectExists(connect, "the settings have the connection")
        let host = app.textFields["Name or IP"]
        let port = app.textFields["Port"]
        expect(host, "value == %@", currentHost)
        expect(port, "value == %@", currentPort)
        replace(port, with: "")
        XCTAssertFalse(connect.isEnabled, "Connect waits for a port")
        app.navigationBars["Connection"].buttons.firstMatch.tap()
        expectGone(connect)
        app.buttons["Close"].tap()
        XCTAssertTrue(alpha.exists, "going back keeps the connection")

        // The other Mac has a pairing of its own, so it turns this iPhone
        // away.
        openConnection()
        replace(port, with: String(try XCTUnwrap(other.port)))
        connect.tap()
        let unpaired = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'not paired with the Mac'"))
        expectExists(unpaired.firstMatch, "a Mac the iPhone is not paired with refuses it")
        expectGone(alpha, "the first Mac's workspaces leave")

        openConnection()
        replace(port, with: currentPort)
        connect.tap()
        expectExists(alpha, "the sidebar lists the paired Mac's workspaces again")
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
