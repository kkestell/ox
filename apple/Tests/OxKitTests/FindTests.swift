import Foundation
import Testing
@testable import OxKit

private struct Case: Decodable {
    let markdown: String
    let phrase: String
    let count: Int
}

private func entry(_ position: Int, _ text: String, complete: Bool = true) -> Entry {
    Entry(position: position, work: 1, .text(text, thinking: false, complete: complete))
}

private func found(_ hits: [(Int, Int)], for text: String = "fox", newest: Int? = nil) -> Find.Answer {
    Find.Answer(text: text, hits: hits.map { decoded(["position": $0.0, "count": $0.1]) }, newest: newest)
}

@Suite struct FindTests {
    // walk is where find goes in steps, with what its bar says there.
    private func walk(_ find: Find, by offset: Int, steps: Int) -> [String] {
        var find = find
        return (0..<steps).map { _ in
            defer { find.step(offset) }
            return "\(find.current!.position).\(find.current!.nth) \(find.count)"
        }
    }

    @Test func matchesGoFromTheNewestBackAndAround() {
        var find = Find(text: "fox")
        find.settle(found([(9, 2), (4, 1)]))
        #expect(walk(find, by: 1, steps: 4) == ["9.1 1 of 3", "9.0 2 of 3", "4.0 3 of 3", "9.1 1 of 3"])
        #expect(walk(find, by: -1, steps: 2) == ["9.1 1 of 3", "4.0 3 of 3"])
    }

    @Test func theMatchStaysAsMoreIsSaidAndAnotherTextStartsOver() {
        var find = Find(text: "fox")
        find.settle(found([(9, 1), (4, 1)]))
        find.step(1)
        let (older, visits) = (find.current, find.visits)
        find.settle(found([(12, 2), (9, 1), (4, 1)]))
        #expect(find.current == older && find.visits == visits && find.count == "4 of 4")
        find.settle(found([(12, 1), (4, 1)], for: "a fox"))
        #expect(find.current?.position == 12 && find.visits > visits)
    }

    @Test func theBarSaysWhenThereAreNoMatchesOrNoneCouldBeLookedFor() {
        var find = Find(text: "fox")
        #expect(find.count == "")
        find.settle(found([]))
        #expect(find.count == "Not found")
        find.step(1)
        #expect(find.current == nil)
        find.settle(Find.Answer(text: "fox", newest: nil, error: "No link."))
        #expect(find.count == "Can’t search" && find.failure == "No link.")
    }

    @Test func theAppFindsAsManyAsOxd() throws {
        let fixture = URL(filePath: #filePath).appending(path: "../../../../crates/oxd/tests/fixtures/phrases.json")
        for each in try JSONDecoder().decode([Case].self, from: Data(contentsOf: fixture.standardizedFileURL)) {
            let marks = Marks.phrase(each.phrase, at: nil)
            let found = entry(0, each.markdown).rows.flatMap(\.kind.said).flatMap { marks.marks(in: $0) }
            #expect(found.count == each.count, "“\(each.phrase)” in \(each.markdown)")
        }
    }

    // A reply is a row for each chunk, and a row's blocks each highlight their own.
    @MainActor
    @Test func theCurrentMatchIsInOneTextOfOneRow() throws {
        let transcript = LiveTranscript(Conversation(entries: [
            entry(4, "A fox.\n\nA fox and a fox.\n\n- hen\n- fox\n- fox"), entry(5, "No match."),
        ]))
        var find = Find(text: "fox")
        find.settle(found([(4, 5)]))
        var places: [String] = []
        for _ in 0..<5 {
            let row = try #require(transcript.row(of: find.current!, find))
            let marks = try #require(transcript.marks(of: row, find))
            let texts = transcript.entry(4).first { $0.id == row }!.kind.said
            for (i, text) in texts.enumerated() {
                let here = marks.after(Array(texts[..<i])).marks(in: text).firstIndex { $0.mark == .current }
                if let here { places.append("\(row.part).\(i).\(here)") }
            }
            #expect(transcript.entry(4).filter { transcript.marks(of: $0.id, find)!.leads }.count == 1)
            find.step(1)
        }
        #expect(places == ["1.3.0", "1.2.0", "1.0.1", "1.0.0", "0.0.0"])
        #expect(transcript.marks(of: Row.ID(position: 5, part: 0), find) == nil)
        #expect(transcript.row(of: find.current!, find) != nil)
    }

    @Test func aFilesLastLineEndsItAndStartsNoOther() {
        let lines = SourceLines("é\n\nab\n")
        #expect(lines.starts == [0, 2, 3])
        #expect([0, 1, 2, 3, 5].map(lines.line) == [0, 0, 1, 2, 2])
        #expect(SourceLines("").count == 1 && SourceLines("a\nb").count == 2)
    }
}
