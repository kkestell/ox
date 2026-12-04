import AppKit
import XCTest

// The composer: typing, sending, stopping, skills, images, and settings.
final class ComposerTests: OxUITestCase {
    func testReturnSendsAndShiftReturnStartsALine() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        type("line one")
        app.typeKey(.return, modifierFlags: .shift)
        type("line two")
        expect(app.prompt, "value == 'line one\\nline two'")
        app.typeKey(.return, modifierFlags: [])
        expect(app.prompt, "value == ''")
        expectExists(app.rows("input").firstMatch, "the prompt shows in the transcript")
        expectExists(app.text("You said: line one"))
        expectExists(app.session(labeled: "Titled line one line"), "the first prompt titles the session")
    }

    func testABlankPromptIsNotSent() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is empty")
        type("   ")
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is blank")
        app.typeKey(.return, modifierFlags: [])
        expect(app.prompt, "value == '   '")
        XCTAssertFalse(app.rows("input").firstMatch.exists, "nothing was sent")
    }

    func testTheDraftSurvivesSwitchingSessions() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [
                SessionSpec(workspace: "alpha", prompt: "first one here"),
                SessionSpec(workspace: "alpha", prompt: "second one here"),
            ]))
        let first = app.session(fixture.sessions[0].id), second = app.session(fixture.sessions[1].id)
        first.click()
        type("unsent words")
        second.click()
        expect(app.window, "title == 'Titled second one here'")
        expect(app.prompt, "value == ''")
        first.click()
        expect(app.prompt, "value == 'unsent words'")
    }

    func testSendButtonSends() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        type("by the button")
        XCTAssertEqual(app.action.label, "Send")
        app.action.click()
        expectExists(app.text("You said: by the button"))
        expect(app.prompt, "value == ''")
    }

    func testSkillCompletion() throws {
        try requireClaude()
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            skills: [SkillSpec(name: "review", description: "Review the change")], claude: true))
        app.typeKey("n", modifierFlags: .command)
        choose("Model", "Haiku")
        expectExists(app.menuButton("composer-settings", "Haiku"))
        type("/re")
        let skill = app.element("skill-review")
        expectExists(skill, "the skill menu offers the matching skill")
        app.typeKey(.return, modifierFlags: [])
        expect(app.prompt, "value == '/ox:review '")
        expectGone(skill, "choosing a skill closes the menu")
    }

    func testEscapeClosesTheSkillMenu() throws {
        try requireClaude()
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            skills: [SkillSpec(name: "review", description: "Review the change")], claude: true))
        app.typeKey("n", modifierFlags: .command)
        choose("Model", "Haiku")
        type("/")
        let skill = app.element("skill-review")
        expectExists(skill)
        app.typeKey(.escape, modifierFlags: [])
        expectGone(skill)
        expect(app.prompt, "value == '/'")
    }

    func testAPromptSentWhileWorkingIsPending() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        send("slow")
        expect(app.action, "label == 'Stop'")
        send("after that")
        let pending = app.rows("pending").firstMatch
        expectExists(pending, "the waiting prompt shows")
        XCTAssertTrue(pending.text("after that").exists)
        type("more")
        XCTAssertFalse(app.action.isEnabled, "Send waits while a prompt is pending")
        app.typeKey(.escape, modifierFlags: [])
        expectExists(app.rows("error").firstMatch.text("Interrupted"), "the transcript shows the stop")
        expectGone(pending, "Stop drops the pending prompt")
        // The dropped prompt returns ahead of the text typed since.
        expect(app.prompt, "value == 'after that\\nmore'")
    }

    func testEscapeStops() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        send("slow")
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        app.typeKey(.escape, modifierFlags: [])
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }

    func testStopFromTheButtonsMenu() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        send("slow")
        type("half typed")
        expect(app.action, "label == 'Send'")
        contextMenu(app.action, "Stop")
        expectExists(app.text("Working 1."))
        expect(app.prompt, "value == 'half typed'")
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        app.typeKey(.return, modifierFlags: [])
        expectExists(app.text("You said: half typed"), timeout: 20)
    }

    func testPastedImagesAttachAndSend() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        expectExists(app.prompt)
        copy(png())
        paste()
        let thumbnail = app.images["Image 1 of 1"]
        expectExists(thumbnail, "the pasted image attaches")
        // XCUITest finds no hit point inside the strip's scroll view, so the
        // click goes to the button's center.
        app.buttons["Remove Image 1"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).click()
        expectGone(thumbnail, "removing it detaches it")
        copy(png())
        paste()
        expectExists(thumbnail)
        send("see the picture")
        let images = app.rows("input-images").firstMatch
        expectExists(images, "the sent images show in the transcript")
        expectExists(app.text("You said: see the picture"))
        let stored = images.buttons["Image 1 of 1"]
        expectExists(stored)
        stored.click()
        let done = app.buttons["Done"]
        expectExists(done, "clicking a sent image opens it")
        done.click()
        expectGone(done)
    }

    func testImagesOverTheLimitAreRefused() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        expectExists(app.prompt)
        // A PNG signature is all the composer checks before the size.
        var data = png()
        data.append(Data(count: 11 << 20))
        copy(data)
        paste()
        let error = app.element("composer-error")
        expectExists(error)
        expect(error, "value CONTAINS 'larger than 10 MiB'")
        XCTAssertFalse(app.images["Image 1 of 1"].exists)
    }

    func testAPromptOverTheSizeLimitIsRefused() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha")]))
        app.session(fixture.sessions[0].id).click()
        expectExists(app.prompt)
        let text = String(repeating: "a", count: (1 << 20) + 10)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        paste()
        eventually("the long text is pasted") { (app.prompt.value as? String)?.count == text.count }
        app.typeKey(.return, modifierFlags: [])
        let error = app.element("composer-error")
        expectExists(error, "the prompt is refused")
        XCTAssertFalse(app.rows("input").firstMatch.exists, "nothing was sent")
        XCTAssertEqual((app.prompt.value as? String)?.count, text.count, "the prompt stays")
    }

    func testChangesASessionSetting() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "settings please now")]))
        let id = fixture.sessions[0].id
        app.session(id).click()
        expectExists(app.menuButton("composer-settings", "Test Model"))
        choose("Model", "Other Model")
        expectExists(app.menuButton("composer-settings", "Other Model"))
        eventually("oxd applies the change") { (try? fixture.settings(id)["model"] as? String) == "other-model" }
    }

    // copy puts image data on the general pasteboard as a PNG.
    private func copy(_ data: Data) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(data, forType: .png)
    }

    private func png() -> Data {
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 8, pixelsHigh: 8, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        return rep.representation(using: .png, properties: [:])!
    }
}
