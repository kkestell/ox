import XCTest

final class PhoneUITests: XCTestCase {
    @MainActor
    func testOpenSessionsAndComposeWithReturn() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        let endpoint = try XCTUnwrap(environment["OX_TEST_ENDPOINT"], "Run apple/iOS/test.py")
        let path = try XCTUnwrap(environment["OX_TEST_WORKSPACE"])
        let existingLabel = try XCTUnwrap(environment["OX_TEST_SESSION_LABEL"])
        let app = XCUIApplication()
        app.launchArguments = ["-macEndpoint", endpoint]
        app.launch()

        let existingSession = app.staticTexts[existingLabel].firstMatch
        XCTAssertTrue(existingSession.waitForExistence(timeout: 10))
        existingSession.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 10))

        app.buttons["Files"].tap()
        let src = app.staticTexts["src"]
        XCTAssertTrue(src.waitForExistence(timeout: 10))
        src.tap()
        XCTAssertTrue(app.staticTexts["main.go"].waitForExistence(timeout: 10))
        attach(app, "Files")
        app.staticTexts["notes.txt"].tap()
        let file = app.textViews.matching(NSPredicate(format: "value == %@", "Hello from Ox.\n")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        attach(app, "File")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["main.go"].waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 10))

        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(existingSession.waitForExistence(timeout: 10))

        let add = app.buttons["Add Workspace"]
        XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        add.tap()
        let dialog = app.alerts["Add Workspace"]
        let folder = dialog.textFields.firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 5))
        folder.tap()
        folder.typeText(path)
        let confirm = dialog.buttons["Add"]
        XCTAssertTrue(confirm.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        confirm.tap()

        let workspace = URL(fileURLWithPath: path).lastPathComponent
        let heading = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'workspace-' AND label == %@", workspace)).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 10))
        heading.press(forDuration: 1)
        let new = app.buttons["New Session…"].firstMatch
        XCTAssertTrue(new.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        new.tap()

        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        let draft = "First line.\nSecond line."
        editor.typeText(draft)
        XCTAssertEqual(editor.value as? String, draft)
        XCTAssertTrue(app.buttons["Send"].firstMatch.isEnabled)
    }

    @MainActor
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
