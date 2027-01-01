import XCTest

// The links to the files that an agent names.
final class FileLinksTests: OxUITestCase {
    func testAPathOpensItsFileAtItsLines() throws {
        let lines = (1...300).map { "line \($0)\n" }.joined()
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["src/a.txt": lines])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "See `a.txt:150-152` and `gone.txt`.")]), selecting: 0)
        let link = app.links["a.txt:150-152"]
        expectExists(link, "a file that is there is a link")
        XCTAssertFalse(app.links["gone.txt"].exists)
        activate(link)
        let source = app.textViews["source"]
        expect(source, "value CONTAINS 'line 300'")
#if os(iOS)
        let bar = source.otherElements.matching(NSPredicate(format: "label BEGINSWITH 'Vertical scroll bar'")).firstMatch
        expect(bar, "value != '0%'")
        back()
        expectExists(link, "the file was over the chat")
#endif
    }

    // A click anywhere else on the call's row opens the call.
    func testACallsPathOpensItsFile() throws {
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha", files: ["src/a.txt": "one\n"])],
            sessions: [SessionSpec(workspace: "alpha", prompt: "read src/a.txt")]), selecting: 0)
        let call = app.buttons["Done, Read src/a.txt"]
        expectExists(call)
        // The path starts about 90 points in.
        let (verb, path) = (CGVector(dx: 60, dy: 9), CGVector(dx: 125, dy: 9))
        activate(call, at: verb)
        expect(call, "value == 'Expanded'")
        activate(call, at: verb)
        expect(call, "value == 'Collapsed'")
        activate(call, at: path)
        expect(app.textViews["source"], "value CONTAINS 'one'")
    }
}
