import Testing
@testable import OxKit

@Suite struct SkillCompletionTests {
    let skills = [Skill(name: "echo"), Skill(name: "review"), Skill(name: "explain")]

    private func names(_ draft: String) -> [String] {
        matchingSkills(draft: draft, skills: skills).map(\.name)
    }

    @Test func aSlashTokenMatchesSkillNamePrefixesIgnoringCase() {
        #expect(names("/") == ["echo", "review", "explain"])
        #expect(names("/EC") == ["echo"])
        #expect(names("/e") == ["echo", "explain"])
        #expect(names("/zz") == [])
    }

    @Test func onlyAWholeDraftOfOneSlashTokenMatches() {
        for draft in ["", "hi", " /e", "/e x", "/e\n"] {
            #expect(names(draft) == [], "\(draft.debugDescription)")
        }
    }

    @Test func aSkillsCommandLeavesRoomForArguments() {
        #expect(Skill(name: "echo").command == "/echo ")
    }
}
