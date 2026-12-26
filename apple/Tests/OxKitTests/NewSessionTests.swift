import Testing
@testable import OxKit

private func choices(_ values: String...) -> [Choice] { values.map { Choice(value: $0, name: $0) } }

private let opus = Model(id: "opus", name: "Opus", efforts: choices("low", "high", "max"))
private let haiku = Model(id: "haiku", name: "Haiku", efforts: choices("low", "high"))
private let plain = Model(id: "plain", name: "Plain", efforts: [])

@Suite struct NewSessionTests {
    @Test func picksKeepWhatIsOfferedAndElseTakeTheFirst() {
        let models = [opus, haiku, plain]
        func picked(_ model: String?, _ effort: String?) -> Picks {
            picks(of: models, wanted: Picks(model: model, effort: effort))
        }
        #expect(picked("haiku", "high") == Picks(model: "haiku", effort: "high"))
        #expect(picked("haiku", "max") == Picks(model: "haiku", effort: "low"))
        #expect(picked("plain", "high") == Picks(model: "plain", effort: nil))
        #expect(picked("gone", "max") == Picks(model: "opus", effort: "max"))
        #expect(picks(of: [], wanted: Picks(model: "opus", effort: "low")) == Picks())
    }

    @Test func theModelsTickedNarrowWhatAHarnessOffers() {
        let ticked = [HarnessModel(harness: "claude", id: "opus", name: "Opus", efforts: choices("max"))]
        #expect(narrow([opus, haiku], harness: "claude", ticked: ticked).map(\.efforts) == [choices("max")])
        #expect(narrow([opus, haiku], harness: "claude", ticked: []) == [opus, haiku], "none ticked offers all")
        #expect(narrow([haiku], harness: "claude", ticked: ticked) == [haiku], "the one ticked is gone")
        #expect(offers(ticked, harness: "claude") && !offers(ticked, harness: "ox"))
        #expect(offers([], harness: "ox"))
    }

    @Test func aSearchKeepsTheModelsWithEveryWordOfIt() {
        let groups = modelGroups(
            [HarnessInfo(id: "claude", name: "Claude Code"), HarnessInfo(id: "ox", name: "Ox")],
            offers: ["claude": .offered([opus, haiku]), "ox": .offered([plain])], ticked: [])
        func found(_ search: String) -> [String] { groups.matching(search).flatMap { $0.models.map(\.id) } }
        #expect(found(" ") == ["opus", "haiku", "plain"])
        #expect(found("code OP") == ["opus"])
        #expect(groups.matching("plain").map(\.id) == ["ox"], "a harness without a match goes")
    }

    @Test func aHarnessYetToAnswerHasANoteInPlaceOfModels() {
        let harnesses = [HarnessInfo(id: "claude", name: "Claude Code"), HarnessInfo(id: "ox", name: "Ox")]
        let groups = modelGroups(
            harnesses, offers: ["claude": .offered([haiku]), "ox": .failed("Not signed in")], ticked: [])
        #expect(groups.map(\.models) == [[haiku], []])
        #expect(groups.map(\.note) == [nil, "Not signed in"])
        #expect(modelGroups(harnesses, offers: [:], ticked: []).map(\.note) == ["Loading models…", "Loading models…"])
    }
}
