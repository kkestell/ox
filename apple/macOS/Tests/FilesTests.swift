import XCTest

// The Files inspector and the file it opens in place of the transcript.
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
        app.checkBoxes["files"].click()
    }

    func testBrowsesAndOpensAFile() throws {
        try launchWithFiles()
        let src = app.element("folder-src")
        expectExists(src, "the inspector lists the session's folder")
        XCTAssertTrue(app.element("file-README.md").exists)
        let main = app.element("file-src/main.go")
        XCTAssertFalse(main.exists, "folders start closed")
        src.click()
        expectExists(main, "a click opens the folder")
        main.click()
        expect(app.window, "title BEGINSWITH 'main.go'")
        expectExists(app.textViews.matching(NSPredicate(format: "value CONTAINS 'package main'")).firstMatch,
                     "the file's text shows")
        XCTAssertFalse(app.prompt.exists, "the file takes the transcript's place")
        app.buttons["file-back"].click()
        expectExists(app.prompt, "Back returns to the transcript")
        expect(app.window, "title == 'Titled files please now'")
        XCTAssertTrue(main.exists, "the inspector stays open")
    }

    func testCommandBracketGoesBack() throws {
        try launchWithFiles()
        let readme = app.element("file-README.md")
        expectExists(readme)
        readme.click()
        expect(app.window, "title BEGINSWITH 'README.md'")
        app.typeKey("[", modifierFlags: .command)
        expectExists(app.prompt)
    }

    func testABinaryFileSaysWhyItWontOpen() throws {
        try launchWithFiles()
        let binary = app.element("file-data.bin")
        expectExists(binary)
        binary.click()
        expectExists(app.text("Can’t Open File"))
    }

    func testTheToggleHidesTheInspector() throws {
        try launchWithFiles()
        let readme = app.element("file-README.md")
        expectExists(readme)
        app.checkBoxes["files"].click()
        expectGone(readme)
    }
}
