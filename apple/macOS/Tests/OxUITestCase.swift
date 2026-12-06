import XCTest

// OxUITestCase starts a disposable oxd for each test and launches the test
// copy of Ox.app against it, with no saved window state. Both stop when the
// test ends, pass or fail.
@MainActor
class OxUITestCase: XCTestCase {
    var app: XCUIApplication!
    var fixture: Fixture!

    // open launches Ox.app on the running fixture, as a relaunch does.
    func open(select: String? = nil) throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["OX_TEST_APP"], "run apple/macOS/test.py")
        let app = XCUIApplication(url: URL(filePath: path))
        app.launchArguments = ["--socket", fixture.socket, "-ApplePersistenceIgnoreState", "YES"]
        if let select { app.launchArguments += ["-select", select] }
        app.launch()
        self.app = app
        addTeardownBlock { @MainActor in app.terminate() }
        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 10), "the window opens")
        if let first = fixture.workspaces.values.first(where: { !$0.id.isEmpty }) {
            XCTAssertTrue(app.workspace(first.id).waitForExistence(timeout: 10), "the sidebar lists the workspaces")
        }
    }

    // A failure keeps the windows' element trees beside its screenshot. The
    // menu bar stays out: its Apple menu lists the user's recent items.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        if let app, app.state == .runningForeground || app.state == .runningBackground {
            let windows = app.windows.allElementsBoundByIndex.map(\.debugDescription)
            let menus = app.windows.menus.allElementsBoundByIndex.map(\.debugDescription)
            let tree = XCTAttachment(string: (windows + menus).joined(separator: "\n"))
            tree.name = "Element tree"
            tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }

    func activate(_ element: XCUIElement) {
        element.click()
    }

    // showSidebar does nothing: the sidebar always shows beside the session.
    func showSidebar() {}

    // scrollTranscript scrolls the transcript up, 600 points partway and
    // 3000 otherwise.
    func scrollTranscript(partway: Bool = false) {
        app.transcript.scroll(byDeltaX: 0, deltaY: partway ? 600 : 3000)
    }

    // settleComposer waits until the composer rests at one row, as it does
    // scrolled up: the prompt centered in a row the action button's height,
    // with the button at its trailing end. A scroll that begins as the
    // composer shrinks does not move the transcript, and the shrink brings
    // their middles level only as it ends. The prompt's frame is its scroll
    // view's, which the composer lays out; the text view inside it sizes to
    // its text. Each reading comes from one snapshot.
    func settleComposer(file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date.now.addingTimeInterval(10)
        var reading = "no snapshot"
        while true {
            if let all = try? elements(app.snapshot()),
               let prompt = all.first(where: {
                   $0.elementType == .scrollView && $0.children.contains { $0.identifier == "prompt" }
               }),
               let action = all.first(where: { $0.identifier == "composer-action" }) {
                if abs(prompt.frame.midY - action.frame.midY) <= 0.5 { return }
                reading = "prompt middle \(prompt.frame.midY), action button middle \(action.frame.midY)"
            }
            guard Date.now < deadline else {
                return XCTFail("the composer rests at one row: \(reading)", file: file, line: line)
            }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    // restingGap is how far the newest row ends above the prompt when the
    // transcript rests at its bottom, measured on a long session.
    private static let restingGap: CGFloat = 46

    // expectAtNewest waits until the transcript rests at its newest row: no
    // Scroll to Bottom button shows, and the lowest reply ends just above
    // the prompt rather than past the end. Each measurement comes from one
    // snapshot, so rows that move while it is taken cannot skew it.
    func expectAtNewest(file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date.now.addingTimeInterval(10)
        var reading = "no snapshot"
        while true {
            if let all = try? elements(app.snapshot()),
               let prompt = all.first(where: { $0.identifier == "prompt" }),
               let bottom = all.filter({ $0.identifier == "row-reply" }).map(\.frame.maxY).max() {
                let jump = all.contains { $0.elementType == .button && $0.label == "Scroll to Bottom" }
                let gap = prompt.frame.minY - bottom
                if !jump && gap >= 0 && gap <= Self.restingGap + 16 { return }
                reading = "button \(jump), \(gap) points above the prompt"
            }
            guard Date.now < deadline else {
                return XCTFail("the transcript rests at its newest row: \(reading)", file: file, line: line)
            }
            RunLoop.current.run(until: .now.addingTimeInterval(0.1))
        }
    }

    // type types text into the prompt, which has focus whenever the
    // composer appears.
    func type(_ text: String) {
        expectExists(app.prompt, "the prompt shows")
        app.prompt.typeText(text)
    }

    // submit presses Return in the prompt.
    func submit() {
        app.prompt.typeText("\r")
    }
}
