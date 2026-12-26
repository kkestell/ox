import Testing
@testable import UrKit

@Suite struct RepositoriesTests {
    private func checkout(_ path: String, changed: Bool = false, unmerged: Int = 0) -> Checkout {
        Checkout(path: path, head: "fix", changed: changed, unmerged: unmerged)
    }

    @Test func aDirectoryIsInTheInnermostCheckout() {
        var repositories = Repositories()
        let outer = Repository(id: "/w/.git", base: "main", checkouts: [checkout("/w"), checkout("/w-fix")])
        repositories.put(outer, scan: 1)
        repositories.put(Repository(id: "/w/lib/.git", base: nil, checkouts: [checkout("/w/lib")]), scan: 2)
        func path(_ directory: String) -> String? { repositories.place(of: directory)?.checkout.path }
        #expect(path("/w") == "/w")
        #expect(path("/w/src") == "/w")
        #expect(path("/w/lib/src") == "/w/lib")
        #expect(path("/w-fix/src") == "/w-fix")
        #expect(path("/w-other") == nil)
        repositories.put(Repository(id: "/w/.git", base: nil, checkouts: []), scan: 3)
        #expect(path("/w") == nil, "a repository without checkouts is gone")
    }

    @Test func changesOpenWithAComparisonThatHasSome() {
        func place(changed: Bool, unmerged: Int) -> Place {
            Place(checkout: checkout("/w", changed: changed, unmerged: unmerged), repository: "r", base: "main", scan: 1)
        }
        #expect(place(changed: false, unmerged: 0).firstComparison == .uncommitted)
        #expect(place(changed: true, unmerged: 1).firstComparison == .uncommitted)
        #expect(place(changed: false, unmerged: 1).firstComparison == .branch)
        #expect(place(changed: false, unmerged: 0).unmerged == nil)
        #expect(place(changed: false, unmerged: 1).unmerged == "1 commit not in main")
        #expect(place(changed: false, unmerged: 2).unmerged == "2 commits not in main")
    }

    @Test func aHunksLinesHaveTheirNumbersInTheFileThatHasThem() {
        // The last begins with a mark that joins the sign before it into one character.
        let hunk = FileDiff.Hunk(old: 5, new: 7, lines: [" a", "-b", "-c", "+d", " ", "+\u{301}e"])
        #expect(hunk.diffLines == [
            DiffLine(kind: .same, number: 7, text: "a"), DiffLine(kind: .removed, number: 6, text: "b"),
            DiffLine(kind: .removed, number: 7, text: "c"), DiffLine(kind: .added, number: 8, text: "d"),
            DiffLine(kind: .same, number: 9, text: ""), DiffLine(kind: .added, number: 10, text: "\u{301}e"),
        ])
    }
}
