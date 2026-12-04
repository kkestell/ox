import XCTest

// The Settings window's iPhone and OpenRouter tabs.
final class SettingsTests: OxUITestCase {
    // settings opens the Settings window on tab.
    private func open(tab: String) {
        app.typeKey(",", modifierFlags: .command)
        let window = app.windows.matching(identifier: "com_apple_SwiftUI_Settings_window").firstMatch
        expectExists(window, "Settings opens")
        window.toolbars.buttons[tab].click()
        expect(window, "title == %@", tab)
    }

    func testIPhoneTabExplainsConnectionsAreOff() throws {
        try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        open(tab: "iPhone")
        expectExists(app.text("iPhone connections are off."))
    }

    func testRemovesAndSavesTheOpenRouterKey() throws {
        try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        open(tab: "OpenRouter")
        let remove = app.buttons["Remove"]
        expectExists(remove, "a stored key offers Remove")
        remove.click()
        let field = app.secureTextFields.firstMatch
        expectExists(field, "without a key, the tab asks for one")
        let save = app.buttons["Save"]
        XCTAssertFalse(save.isEnabled, "Save waits for a key")
        field.click()
        field.typeText("sk-or-v1-test")
        XCTAssertTrue(save.isEnabled)
        save.click()
        expectExists(remove, "the saved key shows as stored")
        XCTAssertFalse(app.text("sk-or-v1-test").exists, "the saved key is never shown")
    }
}
