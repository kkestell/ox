import Testing
@testable import OxKit

private func efforts(_ ids: String...) -> [Option] { ids.map { Option(id: $0, name: $0) } }

private let catalog = Catalog(
    harnesses: [
        "claude": .init(models: [
            Model(id: "opus", name: "Opus", efforts: efforts("low", "high", "max")),
            Model(id: "haiku", name: "Haiku", efforts: efforts("low", "high")),
        ], skills: true),
        "ur": .init(models: [
            Model(id: "flash", name: "Flash", efforts: efforts("minimal", "low")),
            Model(id: "plain", name: "Plain", efforts: []),
        ], skills: false),
    ],
    permissionModes: [Option(id: "manual", name: "Manual"), Option(id: "auto", name: "Auto")],
    defaults: Catalog.Defaults(harness: "claude", settings: Settings(model: "haiku", effort: "high", permissionMode: "manual")))

@Suite struct NewSessionTests {
    @Test func choosingAModelKeepsAnOfferedEffort() {
        var form = NewSessionForm(workspaceID: "w", defaults: catalog.defaults)
        form.choose(harness: "claude", model: "opus", in: catalog)
        #expect(form.effort == "high")
        form.choose(harness: "ur", model: "flash", in: catalog)
        #expect(form.effort == "minimal", "the model's first effort")
        form.choose(harness: "ur", model: "plain", in: catalog)
        #expect(form.effort == "")
        form.choose(harness: "claude", model: "opus", in: catalog)
        #expect(form.effort == "low")
        #expect(form.efforts(in: catalog).map(\.id) == ["low", "high", "max"])
    }
}
