import XCTest

// Choosing the models to pick from for a session.
final class PhoneSettingsTests: UrUITestCase {
    func testAModelTurnedOnIsTheOnlyOneToPick() throws {
        try launch(Spec(workspaces: [WorkspaceSpec(name: "alpha")]))
        app.buttons["Settings"].tap()
        let models = app.buttons["Models"]
        expectExists(models)
        models.tap()
        let model = app.switches.matching(NSPredicate(format: "label CONTAINS 'Other Model'")).firstMatch
        expectExists(model)
        model.switches.firstMatch.tap()
        expect(model, "value == '1'")
        app.navigationBars["Models"].buttons.firstMatch.tap()
        app.buttons["Close"].tap()

        app.buttons["New Session in alpha"].tap()
        modelShows("Other Model", "a draft starts on the model turned on")
    }
}
