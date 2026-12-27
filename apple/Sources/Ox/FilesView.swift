import OxKit
import SwiftUI

// FilesView is the selected session's directory as a tree, whose folders open
// in place. Clicking a file on the Mac opens it in a tab, which a double-click
// keeps. On iPhone, tapping one pushes it.
struct FilesView: View {
    let store: Store

    var body: some View {
        if let session = store.selectedSession, let directory = store.listing?.sessions[session]?.directory {
            FileTree(store: store, directory: directory).id(session)
        }
    }
}

private struct FileTree: View {
    let store: Store
    let directory: String
    // folders is what each folder shown so far has, by path.
    @State private var folders: [String: Loaded<[FolderEntry]>] = [:]
    // changes is how files and folders differ from the last commit, by path.
    @State private var changes: [String: ChangedFile.Change] = [:]

    var body: some View {
        let checkout = store.place(of: directory)?.checkout.path
        // A stack, since a task on a Group would restart as its content changes.
        ZStack {
            switch folders[directory] {
            case nil: ProgressView()
            case .value([]): ContentUnavailableView("No Files", systemImage: "folder")
            case .value, .failed: list
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            ForEach(shownFolders, id: \.self) { folder in
                Color.clear.task { await store.followFolder(folder) { folders[folder] = $0 } }
            }
        }
        // The sidebar has oxd look only where sessions work that aren't archived.
        .task(id: directory) { await store.survey([directory]) }
        .task(id: checkout) {
            guard let checkout else { return changes = [:] }
            await store.followChanges(in: checkout, .uncommitted) {
                if case .value(let files) = $0 { changes = changesByPath(files, in: checkout) }
            }
        }
    }

    // shownFolders are the directory and each open folder whose row shows.
    private var shownFolders: [String] {
        func within(_ folder: String) -> [String] {
            guard case .value(let entries)? = folders[folder] else { return [folder] }
            return [folder] + entries.filter(\.folder).map { "\(folder)/\($0.name)" }
                .filter(store.openFolders.contains).flatMap(within)
        }
        return within(directory)
    }

#if os(macOS)
    private var list: some View {
        List(selection: Binding(
            get: { store.panes.activePane?.shown },
            set: { path in if let path { store.arrange { $0.open(path) } } }
        )) { rows }
            .listStyle(.sidebar)
            .contextMenu(forSelectionType: String.self) { _ in
            } primaryAction: { paths in
                store.arrange { panes in paths.forEach { panes.keep($0) } }
            }
            .accessibilityLabel("Files")
    }
#else
    private var list: some View {
        List { rows.listRowSeparator(.hidden) }
            .listStyle(.plain)
            .accessibilityLabel("Files")
    }
#endif

    private var rows: some View {
        FolderRows(store: store, folder: directory, folders: folders, changes: changes)
    }
}

// FolderRows are a row for each entry of a folder, or why it can't be listed.
private struct FolderRows: View {
    let store: Store
    let folder: String
    let folders: [String: Loaded<[FolderEntry]>]
    let changes: [String: ChangedFile.Change]

    var body: some View {
        switch folders[folder] {
        case nil: EmptyView()
        case .failed(let message): Text(message).foregroundStyle(.secondary)
        case .value(let entries):
            // Only a file's row has a path, so only it can be selected.
            ForEach(entries, id: \.self) { entry in
                let path = "\(folder)/\(entry.name)"
                if entry.folder {
                    row(ofFolder: path, entry.name)
                } else {
                    file(path, entry.name)
                }
            }
        }
    }

    // On iPhone a DisclosureGroup has its chevron at the row's far end, where
    // it looks like one that leads to another screen. So a folder's row there
    // is a button that starts with its chevron, as the web's does.
    @ViewBuilder
    private func row(ofFolder path: String, _ name: String) -> some View {
        let label = EntryLabel(name: name, symbol: "folder", change: changes[path])
        let contents = FolderRows(store: store, folder: path, folders: folders, changes: changes)
#if os(macOS)
        DisclosureGroup(isExpanded: open(path)) {
            contents
        } label: {
            label
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { withAnimation { store.toggleFolder(path) } }
        }
#else
        let expanded = store.openFolders.contains(path)
        Button {
            withAnimation(.disclosure(opening: !expanded)) { store.toggleFolder(path) }
        } label: {
            HStack(spacing: chevronSpacing) {
                Chevron(open: expanded).foregroundStyle(.secondary)
                label
            }
            // Not the tint a button gives its label.
            .foregroundStyle(Color.primary)
        }
        .accessibilityValue(
            [changes[path]?.name, expanded ? "Expanded" : "Collapsed"].compactMap(\.self).joined(separator: ", "))
        // A step in, each chevron is under its folder's icon.
        if expanded { contents.padding(.leading, 16 + chevronSpacing) }
#endif
    }

    private func file(_ path: String, _ name: String) -> some View {
        let label = EntryLabel(name: name, symbol: "doc", change: changes[path])
#if os(macOS)
        // Of a gray selection, as the sidebar's is, a name keeps its color.
        return label.tag(path).background(RefusesFirstResponder())
#else
        return NavigationLink(value: Page.file(path)) {
            HStack(spacing: chevronSpacing) {
                Chevron(open: false).hidden()
                label
            }
        }
        .navigationLinkIndicatorVisibility(.hidden)
#endif
    }

#if os(macOS)
    private func open(_ path: String) -> Binding<Bool> {
        Binding(
            get: { store.openFolders.contains(path) },
            set: { if $0 != store.openFolders.contains(path) { store.toggleFolder(path) } })
    }
#else
    private let chevronSpacing: CGFloat = 6
#endif
}

// EntryLabel is a file's or folder's name, in the color of how it changed.
private struct EntryLabel: View {
    let name: String
    let symbol: String
    let change: ChangedFile.Change?

    var body: some View {
        Label {
            if let change { Text(name).foregroundStyle(change.color) } else { Text(name) }
        } icon: {
            Image(systemName: symbol).foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .help(name)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(change?.name ?? "")
    }
}

private extension ChangedFile.Change {
    var name: String {
        switch self {
        case .added: "Added"
        case .deleted: "Deleted"
        case .modified: "Modified"
        }
    }

    var color: AdaptiveColor {
        switch self {
        case .added: .added
        case .deleted: .error
        case .modified: .changed
        }
    }
}
