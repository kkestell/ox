import Testing
@testable import OxKit

@Suite struct FilesTests {
    @Test func foldersComeFirstEachInNaturalOrder() {
        let entries = ["file10", "b/", "File2", "a10/", "a9/", ".env"].map {
            FolderEntry(name: $0.replacing("/", with: ""), folder: $0.hasSuffix("/"))
        }
        #expect(inOrder(entries).map(\.name) == ["a9", "a10", "b", ".env", "File2", "file10"])
    }

    @Test func aFolderChangesAsTheFilesInItDo() {
        func file(_ path: String, _ change: ChangedFile.Change) -> ChangedFile {
            ChangedFile(path: path, from: nil, change: change, lines: nil)
        }
        let changes = changesByPath([
            file("new/deep/a", .added), file("new/b", .added), file("gone/c", .deleted),
            file("src/d", .added), file("src/lib/e", .deleted), file("src/lib/f", .deleted), file("g", .modified),
        ], in: "/w")
        #expect(changes == [
            "/w/new": .added, "/w/new/deep": .added, "/w/new/deep/a": .added, "/w/new/b": .added,
            "/w/gone": .deleted, "/w/gone/c": .deleted, "/w/src": .modified, "/w/src/d": .added,
            "/w/src/lib": .deleted, "/w/src/lib/e": .deleted, "/w/src/lib/f": .deleted, "/w/g": .modified,
        ])
    }

    @Test func markdownGoesByItsExtension() {
        #expect(["/a.md", "/b/README.MD", "/c.markdown"].allSatisfy(isMarkdown))
        #expect(!["/a.mdx", "/md", "/a.md/b.swift"].contains(where: isMarkdown))
    }

    @Test func aPathIsShortInItsDirectoryOnly() {
        #expect(shortPath("/w/src/a", in: "/w") == "src/a")
        #expect(shortPath("/w-fix/a", in: "/w") == "/w-fix/a")
    }
}
