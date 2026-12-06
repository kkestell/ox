import UIKit
import XCTest

// The composer: typing, sending, stopping, skills, images, and settings.
final class ComposerTests: OxUITestCase {
    private func launchSession() throws -> Fixture {
        let fixture = try launch(
            Spec(workspaces: [WorkspaceSpec(name: "alpha")], sessions: [SessionSpec(workspace: "alpha", prompt: "Hello.")]))
        app.session(fixture.sessions[0].id).tap()
        expectExists(app.prompt)
        return fixture
    }

    func testReturnStartsALineAndSendSends() throws {
        try launchSession()
        type("line one\nline two")
        expect(app.prompt, "value == 'line one\\nline two'")
        XCTAssertEqual(app.action.label, "Send")
        app.action.tap()
        expect(app.prompt, "value == ''")
        expectExists(app.text("You said: line one"))
    }

    func testABlankPromptIsNotSent() throws {
        try launchSession()
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is empty")
        type("   ")
        XCTAssertFalse(app.action.isEnabled, "Send is off while the prompt is blank")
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
        first.tap()
        type("unsent words")
        back()
        second.tap()
        expectTitle("Titled second one here")
        expect(app.prompt, "value == ''")
        back()
        first.tap()
        expect(app.prompt, "value == 'unsent words'")
    }

    func testSkillCompletion() throws {
        try requireClaude()
        try launch(Spec(
            workspaces: [WorkspaceSpec(name: "alpha")],
            skills: [SkillSpec(name: "review", description: "Review the change")], claude: true))
        app.buttons["New Session"].tap()
        choose("Model", "Haiku")
        settingsShow("Haiku")
        type("/re")
        let skill = app.element("skill-review")
        expectExists(skill, "the skill menu offers the matching skill")
        skill.tap()
        expect(app.prompt, "value == '/ox:review '")
        expectGone(skill, "choosing a skill closes the menu")
    }

    // A context menu opens once Ox is idle, which it is while a turn works
    // without output.
    func testAPromptSentWhileWorkingIsPending() throws {
        try launchSession()
        send("quiet")
        expect(app.action, "label == 'Stop' AND enabled == true")
        expectExists(app.text("Working 0."), "the turn's only output arrives")
        send("after that")
        let pending = app.rows("pending").firstMatch
        expectExists(pending, "the waiting prompt shows")
        XCTAssertTrue(pending.text("after that").exists)
        expect(app.action, "label == 'Stop' AND enabled == true")
        type("more")
        XCTAssertFalse(app.action.isEnabled, "Send waits while a prompt is pending")
        contextMenu(app.action, "Stop")
        expectExists(app.rows("error").firstMatch.text("Interrupted"), "the transcript shows the stop")
        expectGone(pending, "Stop drops the pending prompt")
        // The dropped prompt returns ahead of the text typed since.
        expect(app.prompt, "value == 'after that\\nmore'")
    }

    func testStopButtonStops() throws {
        try launchSession()
        send("slow")
        expect(app.action, "label == 'Stop'")
        expectExists(app.text("Working 1."), "the reply streams")
        app.action.tap()
        waitForTurn()
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        XCTAssertFalse(app.text("Working 100.").exists, "the reply stopped early")
    }

    func testStopFromTheButtonsMenu() throws {
        try launchSession()
        send("quiet")
        expect(app.action, "label == 'Stop' AND enabled == true")
        expectExists(app.text("Working 0."), "the turn's only output arrives")
        type("half typed")
        expect(app.action, "label == 'Send'")
        contextMenu(app.action, "Stop")
        expect(app.prompt, "value == 'half typed'")
        expectExists(app.rows("error").firstMatch.text("Interrupted"))
        submit()
        expectExists(app.text("You said: half typed"), timeout: 20)
    }

    func testPastedImagesAttachAndSend() throws {
        try launchSession()
        UIPasteboard.general.setData(png(), forPasteboardType: "public.png")
        paste()
        let thumbnail = app.images["Image 1 of 1"]
        expectExists(thumbnail, "the pasted image attaches")
        app.buttons["Remove Image 1"].tap()
        expectGone(thumbnail, "removing it detaches it")
        paste()
        expectExists(thumbnail)
        send("see the picture")
        let images = app.rows("input-images").firstMatch
        expectExists(images, "the sent images show in the transcript")
        expectExists(app.text("You said: see the picture"))
        let stored = images.buttons["Image 1 of 1"]
        expectExists(stored)
        stored.tap()
        let close = app.buttons["QLOverlayDoneButtonAccessibilityIdentifier"]
        expectExists(close, "tapping a sent image opens it in Quick Look")
        close.tap()
        expectGone(close)
    }

    func testImagesOverTheLimitAreRefused() throws {
        try launchSession()
        // A PNG signature is all the composer checks before the size.
        var data = png()
        data.append(Data(count: 11 << 20))
        UIPasteboard.general.setData(data, forPasteboardType: "public.png")
        paste()
        let error = app.staticTexts["composer-error"]
        expectExists(error)
        expect(error, "label CONTAINS 'larger than 10 MiB'")
        XCTAssertFalse(app.images["Image 1 of 1"].exists)
    }

    func testAPromptOverTheSizeLimitIsRefused() throws {
        try launchSession()
        let text = String(repeating: "a", count: (1 << 20) + 10)
        UIPasteboard.general.string = text
        paste()
        eventually("the long text is pasted") { (app.prompt.value as? String)?.count == text.count }
        submit()
        let error = app.element("composer-error")
        expectExists(error, "the prompt is refused")
        XCTAssertEqual(app.rows("input").count, 1, "nothing was sent")
        XCTAssertEqual((app.prompt.value as? String)?.count, text.count, "the prompt stays")
    }

    func testChangesASessionSetting() throws {
        let fixture = try launchSession()
        let id = fixture.sessions[0].id
        settingsShow("Test Model")
        choose("Model", "Other Model")
        settingsShow("Other Model")
        eventually("oxd applies the change") { (try? fixture.settings(id)["model"] as? String) == "other-model" }
    }

    func testChangesTheEffortAndPermissionMode() throws {
        let fixture = try launchSession()
        let id = fixture.sessions[0].id
        choose("Model", "Deep Model")
        settingsShow("Deep Model")
        choose("Effort", "High")
        settingsShow("High")
        choose("Permission Mode", "YOLO")
        eventually("oxd applies the changes") {
            let settings = try? fixture.settings(id)
            return settings?["effort"] as? String == "high" && settings?["permission_mode"] as? String == "yolo"
        }
        XCTAssertEqual(try fixture.settings(id)["model"] as? String, "deep-model")
    }

    func testPhotosFromTheLibraryAttachAndSend() throws {
        try launchSession()
        let attach = app.buttons["attach"]
        expectExists(attach)
        attach.tap()
        onScreen(app.buttons.matching(named("Photo Library")), "the attach menu offers the library").tap()
        let photo = onScreen(app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")), "the picker lists the photo", timeout: 20)
        photo.tap()
        let add = onScreen(app.buttons.matching(named("Add")), "the picker offers Add")
        add.tap()
        expectExists(app.images["Image 1 of 1"], "the chosen photo attaches")
        send("see the photo")
        expectExists(app.rows("input-images").firstMatch, "the sent image shows in the transcript")
        expectExists(app.text("You said: see the photo"))
    }

    private func png() -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).pngData { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
    }
}
