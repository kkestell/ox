import Foundation

// How the apps show a session's files. `web/src/web/files.ts` is the web client's.

/// What the user has open of a session's files.
struct Browsing {
    var panes = Panes()
    /// By path.
    var openFolders: Set<String> = []
}

/// What a file holds.
public enum FileContents: Sendable, Equatable {
    case text(String)
    case image(Data)
}

/// Folders first, then files, each in natural name order, as Finder's.
func inOrder(_ entries: [FolderEntry]) -> [FolderEntry] {
    entries.sorted {
        $0.folder == $1.folder ? $0.name.localizedStandardCompare($1.name) == .orderedAscending : $0.folder
    }
}

/// How each file that differs in the checkout, and each folder above one, changed, by its absolute
/// path. A folder changed as the files in it did, or is modified if they changed in different ways.
public func changesByPath(_ files: [ChangedFile], in checkout: String) -> [String: ChangedFile.Change] {
    var changes: [String: ChangedFile.Change] = [:]
    for file in files {
        var path = Substring(file.path)
        while let slash = path.lastIndex(of: "/") {
            path = path[..<slash]
            let folder = "\(checkout)/\(path)"
            changes[folder] = changes[folder, default: file.change] == file.change ? file.change : .modified
        }
    }
    // A file can be where a folder was.
    for file in files { changes["\(checkout)/\(file.path)"] = file.change }
    return changes
}

/// Whether the file is Markdown, which shows as a preview at first.
public func isMarkdown(_ path: String) -> Bool {
    ["md", "markdown"].contains(URL(filePath: path).pathExtension.lowercased())
}

/// Whether the file is an image that Ox shows, by its name.
public func isImage(_ path: String) -> Bool {
    ["png", "jpg", "jpeg", "gif", "webp"].contains(URL(filePath: path).pathExtension.lowercased())
}

/// `path` relative to `directory`, if it is in it.
public func shortPath(_ path: String, in directory: String) -> String {
    path.hasPrefix("\(directory)/") ? String(path.dropFirst(directory.count + 1)) : path
}
