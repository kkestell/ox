import Foundation

// fileOrder sorts a folder's entries: folders first, then files, each by
// name as Finder compares names.
func fileOrder(_ entries: [FolderEntry]) -> [FolderEntry] {
    entries.sorted {
        $0.folder != $1.folder ? $0.folder : $0.name.localizedStandardCompare($1.name) == .orderedAscending
    }
}

// GitChanges is what the file tree shows of a session's changes: its branch,
// the lines they add and remove, and the status of each changed file and each
// folder above one, by path relative to the session's directory. A folder's
// status is its changed descendants' when they share one, and modified
// otherwise. A path that is both a changed file and above one, as when a file
// replaced a folder, has the file's status.
public struct GitChanges: Sendable, Equatable {
    public let branch: String?
    public let added: Int
    public let removed: Int
    public let statuses: [String: FileStatus]

    public init(_ changes: Changes) {
        var folders: [String: FileStatus] = [:]
        var files: [String: FileStatus] = [:]
        var added = 0
        var removed = 0
        for file in changes.files {
            added += file.added
            removed += file.removed
            files[file.path] = file.status
            var path = Substring(file.path)
            while let slash = path.lastIndex(of: "/") {
                path = path[..<slash]
                let old = folders[String(path)]
                let new = old == nil || old == file.status ? file.status : .modified
                // A folder whose status stays has ancestors whose statuses
                // stay too.
                if old == new { break }
                folders[String(path)] = new
            }
        }
        self.branch = changes.branch
        self.added = added
        self.removed = removed
        self.statuses = folders.merging(files) { _, file in file }
    }
}
