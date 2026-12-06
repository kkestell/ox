import AppKit
import XCTest

// The composer: typing, sending, stopping, skills, images, and settings.
final class ComposerTests: OxUITestCase {
    func testReturnSendsAndShiftReturnStartsALine() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        type("line one")
        app.typeKey(.return, modifierFlags: .shift)
        type("line two")
        expect(app.prompt, "value == 'line one\\nline two'")
        app.typeKey(.return, modifierFlags: [])
        expect(app.prompt, "value == ''")
        expectExists(app.text("You said: line one"))
    }

    func testABlankPromptIsNotSent() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is empty")
        type("   ")
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is blank")
        app.typeKey(.return, modifierFlags: [])
        expect(app.prompt, "value == '   '")
        XCTAssertEqual(app.rows("input").count, 1, "nothing was sent after the first prompt")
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
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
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
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        send("slow")
        expect(app.action, "label == 'Stop' AND enabled == true")
        send("after that")
        let pending = app.rows("pending").firstMatch
        expectExists(pending, "the waiting prompt shows")
        XCTAssertTrue(pending.text("after that").exists)
        expect(app.action, "label == 'Stop' AND enabled == true")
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
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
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
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        send("quiet")
        expect(app.action, "label == 'Stop' AND enabled == true")
        expectExists(app.text("Working 0."), "the turn's only output arrives")
        type("half typed")
        expect(app.action, "label == 'Send'")
        contextMenu(app.action, "Stop")
        expect(app.prompt, "value == 'half typed'")
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        expect(app.action, "label == 'Send' AND enabled == true")
        app.typeKey(.return, modifierFlags: [])
        expectExists(app.text("You said: half typed"), timeout: 20)
    }

    func testPastedImagesAttachAndSend() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        expectExists(app.prompt)
        copy(png())
        paste()
        let thumbnail = app.images["Image 1 of 1"]
        expectExists(thumbnail, "the pasted image attaches")
        clickInScroll(app.buttons["Remove Image 1"])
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
        let preview = app.windows.matching(NSPredicate(format: "title == 'Quick Look'")).firstMatch
        expectExists(preview.scrollViews["Image Preview: Image.png"], "clicking a sent image opens it in Quick Look")
        preview.buttons["close panel button"].click()
        expectGone(preview)
    }

    func testImagesOverTheLimitAreRefused() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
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
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        let id = fixture.sessions[0].id
        app.session(id).click()
        expectExists(app.prompt)
        let text = String(repeating: "a", count: (1 << 20) + 10)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        paste()
        eventually("the long text is pasted") { (app.prompt.value as? String)?.count == text.count }
        app.typeKey(.return, modifierFlags: [])
        let error = app.element("composer-error")
        expectExists(error, "the prompt is refused")
        let history = try fixture.settings(id)["history"] as? [[String: Any]] ?? []
        XCTAssertEqual(history.filter { $0["type"] as? String == "prompt" }.count, 1, "nothing was sent")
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

    func testChangesTheEffortAndPermissionMode() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "settings please now")]))
        let id = fixture.sessions[0].id
        app.session(id).click()
        choose("Model", "Deep Model")
        expectExists(app.menuButton("composer-settings", "Deep Model"))
        choose("Effort", "High")
        expectExists(app.menuButton("composer-settings", "High"))
        choose("Permission Mode", "YOLO")
        eventually("oxd applies the changes") {
            let settings = try? fixture.settings(id)
            return settings?["effort"] as? String == "high" && settings?["permission_mode"] as? String == "yolo"
        }
        XCTAssertEqual(try fixture.settings(id)["model"] as? String, "deep-model")
    }

    func testSessionMenuSendsAndStops() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        type("slow")
        menu("Session", "Send")
        expect(app.prompt, "value == ''")
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        menu("Session", "Stop")
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
    }

    func testSessionMenuShortcutsSendAndStop() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        type("slow")
        app.typeKey("d", modifierFlags: [.command, .shift])
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        app.typeKey(".", modifierFlags: .command)
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
    }

    func testChangesASettingFromTheSessionMenu() throws {
        let fixture = try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            sessions: [SessionSpec(workspace: "alpha", prompt: "settings please now")]))
        let id = fixture.sessions[0].id
        app.session(id).click()
        expectExists(app.menuButton("composer-settings", "Test Model"))
        app.menuBars.menuBarItems["Session"].click()
        let model = app.menuBars.menuItems["Model"]
        expectExists(model, "the Session menu has a Model menu")
        model.hover()
        app.menuBars.menuItems["Other Model"].click()
        expectExists(app.menuButton("composer-settings", "Other Model"))
        eventually("oxd applies the change") { (try? fixture.settings(id)["model"] as? String) == "other-model" }
    }

    func testAttachedImagesAttachAndSend() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        attach(try file("picture.png", png()))
        let thumbnail = app.images["Image 1 of 1"]
        expectExists(thumbnail, "the chosen image attaches")
        send("see the file")
        expectExists(app.rows("input-images").firstMatch, "the sent image shows in the transcript")
        expectExists(app.text("You said: see the file"))
        expectGone(thumbnail, "sending clears the attachment")
    }

    func testAttachedImagesOverTheLimitAreRefused() throws {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).click()
        var data = png()
        data.append(Data(count: 11 << 20))
        attach(try file("large.png", data))
        let error = app.element("composer-error")
        expectExists(error)
        expect(error, "value CONTAINS 'larger than 10 MiB'")
        XCTAssertFalse(app.images["Image 1 of 1"].exists)
    }

    // file writes data to a file in the test runner's temporary directory,
    // the one place its sandbox lets it write, and returns its path.
    private func file(_ name: String, _ data: Data) throws -> String {
        let url = FileManager.default.temporaryDirectory.appending(path: name)
        try data.write(to: url)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url.path(percentEncoded: false)
    }

    // attach chooses the file at path in the Attach Images button's panel.
    private func attach(_ path: String) {
        let button = app.buttons["attach"]
        expectExists(button)
        button.click()
        let open = app.dialogButton("Open")
        XCTAssertTrue(onScreen(open, "the file panel opens").exists)
        app.typeKey("g", modifierFlags: [.command, .shift])
        app.typeText(path + "\r")
        onScreen(open).click()
        expectOffScreen(open)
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
