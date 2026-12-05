import XCTest

// Files, pushed over the session, and the file it pushes in turn.
final class FilesTests: OxUITestCase {
    private func launchWithFiles() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: [
                "README.md": "# Readme\n",
                "src/main.go": "package main\n\nfunc main() {}\n",
                "data.bin": "\u{0}\u{1}\u{2}binary",
            ])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "files please now")]), selecting: 0)
        expectExists(app.prompt)
        app.buttons["Files"].tap()
    }

    func testBrowsesAndOpensAFile() throws {
        try launchWithFiles()
        let src = app.staticTexts["src"]
        expectExists(src, "Files lists the session's folder")
        XCTAssertTrue(app.staticTexts["README.md"].exists)
        let main = app.staticTexts["main.go"]
        XCTAssertFalse(main.exists, "folders start closed")
        src.tap()
        expectExists(main, "a tap opens the folder")
        main.tap()
        expectTitle("main.go")
        expectExists(app.textViews.matching(NSPredicate(format: "value CONTAINS 'package main'")).firstMatch,
                     "the file's text shows")
        back()
        expectTitle("Files")
        XCTAssertTrue(main.exists, "the folder stays open")
        back()
        expectExists(app.prompt, "Back returns to the transcript")
        expectTitle("Titled files please now")
    }

    func testABinaryFileSaysWhyItWontOpen() throws {
        try launchWithFiles()
        let binary = app.staticTexts["data.bin"]
        expectExists(binary)
        binary.tap()
        expectExists(app.text("Can’t Open File"))
    }
}
