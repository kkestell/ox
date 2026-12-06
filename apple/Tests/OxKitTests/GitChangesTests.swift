import Testing

@testable import OxKit

struct GitChangesTests {
    // Each changed file has its status, and each folder above one has its
    // changed descendants' status when they share one, and modified
    // otherwise. A deleted file colors its folders.
    @Test func foldersTakeTheirDescendantsStatus() {
        let changes = GitChanges(Changes(branch: nil, files: [
            ChangedFile(path: "new/a.go", status: .added, added: 3, removed: 0),
            ChangedFile(path: "new/deep/b.go", status: .added, added: 2, removed: 0),
            ChangedFile(path: "mixed/old.go", status: .deleted, added: 0, removed: 7),
            ChangedFile(path: "mixed/sub/c.go", status: .added, added: 1, removed: 0),
            ChangedFile(path: "gone/x/y.go", status: .deleted, added: 0, removed: 4),
            ChangedFile(path: "top.go", status: .modified, added: 5, removed: 2),
        ]))
        #expect(changes.branch == nil)
        #expect(changes.added == 11 && changes.removed == 13)
        #expect(changes.statuses == [
            "new/a.go": .added, "new/deep/b.go": .added, "new/deep": .added, "new": .added,
            "mixed/old.go": .deleted, "mixed/sub/c.go": .added, "mixed/sub": .added, "mixed": .modified,
            "gone/x/y.go": .deleted, "gone/x": .deleted, "gone": .deleted,
            "top.go": .modified,
        ])
    }

    // A path that is both a changed file and above changed files has the
    // file's own status.
    @Test func aFilesOwnStatusWins() {
        let replaced = GitChanges(Changes(branch: "main", files: [
            ChangedFile(path: "a/b.go", status: .added, added: 1, removed: 0),
            ChangedFile(path: "a", status: .deleted, added: 0, removed: 2),
            ChangedFile(path: "c", status: .added, added: 1, removed: 0),
            ChangedFile(path: "c/d.go", status: .deleted, added: 0, removed: 1),
        ]))
        #expect(replaced.statuses == ["a": .deleted, "a/b.go": .added, "c": .added, "c/d.go": .deleted])
    }
}
