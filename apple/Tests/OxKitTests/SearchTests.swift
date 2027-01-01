import Foundation
import Testing
@testable import OxKit

private func session(_ id: Int, _ title: String, in workspace: String = "/w", archived: Bool = false) -> Session {
    var fields = sessionFields(id, in: workspace, archived: archived)
    fields["title"] = title
    return decoded(fields)
}

private func passage(_ session: Int, at position: Int = 3) -> Passage {
    decoded(["session": session, "position": position, "user": true, "excerpt": "It reconnects."])
}

@Suite struct SearchTests {
    @Test func aSessionShowsOnceForItsTitleBeforeWhatItSays() {
        var listing = Listing()
        listing.workspaces = [Workspace(path: "/w"), Workspace(path: "/v")]
        listing.put(session(1, "When the phone reconnects", archived: true))
        listing.put(session(2, "Reconnect a phone", in: "/v"))
        listing.put(session(3, "Phone"))
        listing.put(decoded(sessionFields(4, parent: 3)))
        let drafts = ["a", "b"].map { NewSession(id: $0, form: NewSessionForm(workspaceID: "/w", harness: "ox")) }
        let groups = sessionGroups(listing, drafts: drafts)
        var search = Search(text: " reconnect  PHONE")
        search.answer = ("recon", .value([passage(9), passage(3), passage(2)]))
        let found = searchResults(search, in: groups, labels: ["a": "Phone", "b": "Can the phone reconnect?"])
        #expect(found.titles.map(\.item) == [.newSession("b"), .session("2"), .session("1")])
        #expect(found.titles.map(\.place) == ["w", "v", "w"])
        #expect(found.conversations.map(\.item) == [.session("3")])
        search.text = " "
        #expect(searchResults(search, in: groups, labels: [:]).isEmpty)
    }

    @Test func wordsAreFoundInAnyCaseTheLongestFirst() {
        let text = "é Reconnect in C++?"
        let found = places(of: ["re", "reconnect", "c++"], in: text).compactMap { Range($0, in: text).map { text[$0] } }
        #expect(found == ["Reconnect", "C++"])
        #expect(places(of: [], in: text).isEmpty)
    }

    @MainActor
    @Test func anEntryIsFoundInTheRowWithAWord() {
        let transcript = LiveTranscript(Conversation(entries: [
            Entry(position: 4, work: 1, .text("One.\n\nTwo `words`.\n\nThree.", thinking: false, complete: true)),
            Entry(position: 5, work: 1, .text("words", thinking: false, complete: true)),
        ]))
        func part(_ position: Int, _ word: String) -> Row.ID? {
            transcript.row(of: Found(session: "1", position: position, words: [word]))
        }
        #expect(part(4, "WORDS") == Row.ID(position: 4, part: 1))
        #expect(part(4, "https") == Row.ID(position: 4, part: 0))
        #expect(part(5, "words") == Row.ID(position: 5, part: 0))
        #expect(part(3, "words") == nil)
    }
}
