import Foundation

// fileOrder sorts a folder's entries: folders first, then files, each by
// name as Finder compares names.
func fileOrder(_ entries: [FolderEntry]) -> [FolderEntry] {
    entries.sorted {
        $0.folder != $1.folder ? $0.folder : $0.name.localizedStandardCompare($1.name) == .orderedAscending
    }
}
