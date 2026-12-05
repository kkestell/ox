import OxKit
import SwiftUI

// FileTreeView is the selected session's directory as an outline of folders
// that expand in place and files that open, colored by their Git status,
// under its branch and the lines its changes add and remove. It lists the
// directory again each time it appears, when the selection changes, and, while
// shown, after each of the session's tool results and turns. On the Mac,
// clicking a file shows it in the detail; on iPhone, tapping one pushes it.
struct FileTreeView: View {
    let store: Store

    var body: some View {
        list
            .task(id: store.selectedSession) { store.refreshFiles() }
            .onAppear { store.showingFileTree = true }
            .onDisappear { store.showingFileTree = false }
    }

    @ViewBuilder private var list: some View {
#if os(macOS)
        List(selection: selection) { rows }
            .listStyle(.sidebar)
#else
        List { rows }
            .navigationTitle("Files")
            .navigationBarTitleDisplayMode(.inline)
#endif
    }

    @ViewBuilder private var rows: some View {
        if store.selectedSession != nil {
            ChangesSummary(changes: store.changes)
            FolderRows(store: store, path: "")
        }
    }

#if os(macOS)
    // selection is the file shown. Only Back closes it, so clicking outside
    // the rows leaves it shown.
    private var selection: Binding<String?> {
        Binding(get: { store.openFile }, set: { if let path = $0 { store.showFile(path) } })
    }
#endif
}

// FolderRows are the rows of one folder's entries, with a spinner until it is
// listed.
private struct FolderRows: View {
    let store: Store
    let path: String

    var body: some View {
        switch store.folders[path] {
        case nil:
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .failed(let message):
            Text(message)
                .foregroundStyle(.secondary)
        case .value(let entries):
            ForEach(entries, id: \.rowID) { entry in
                let child = path.isEmpty ? entry.name : path + "/" + entry.name
                let status = statuses[child]
                if entry.folder {
                    DisclosureGroup(isExpanded: expanded(child)) {
                        FolderRows(store: store, path: child)
                    } label: {
#if os(macOS)
                        // Clicking anywhere on a folder's row opens or
                        // closes it, as its disclosure arrow does.
                        EntryLabel(name: entry.name, systemImage: "folder", status: status)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                            .onTapGesture { expanded(child).wrappedValue.toggle() }
                            .accessibilityIdentifier("folder-\(child)")
#else
                        EntryLabel(name: entry.name, systemImage: "folder", status: status)
#endif
                    }
                } else {
#if os(macOS)
                    EntryLabel(name: entry.name, systemImage: "doc", status: status)
                        .accessibilityIdentifier("file-\(child)")
                        .tag(child)
#else
                    NavigationLink(value: FileRoute.file(child)) {
                        EntryLabel(name: entry.name, systemImage: "doc", status: status)
                    }
#endif
                }
            }
        }
    }

    // statuses are the Git statuses of the session's changed files and the
    // folders above them.
    private var statuses: [String: FileStatus] {
        if case .value(let changes) = store.changes { changes.statuses } else { [:] }
    }

    private func expanded(_ path: String) -> Binding<Bool> {
        Binding(get: { store.expanded.contains(path) }, set: { store.setExpanded(path, $0) })
    }
}

// RowID identifies an entry's row. A row's implicit tag is its ID, and
// RowID's type differs from the List's String selection, so only the file
// rows, tagged with their paths, are selectable.
private struct RowID: Hashable {
    let name: String
}

extension FolderEntry {
    fileprivate var rowID: RowID { RowID(name: name) }
}

// EntryLabel is a file's or folder's name, in its Git status's color, with
// its icon in the secondary color.
private struct EntryLabel: View {
    let name: String
    let systemImage: String
    let status: FileStatus?

    var body: some View {
        Label {
            Text(name)
                .foregroundStyle(color)
        } icon: {
            Image(systemName: systemImage)
                .foregroundStyle(.secondary)
        }
    }

    private var color: Color {
        switch status {
        case nil: .primary
        case .added: .green
        case .modified: .orange
        case .deleted: .red
        }
    }
}

// ChangesSummary is the first row of the file tree: the session's branch and
// the lines its changes add and remove, or why they could not be listed. It
// is absent until the first listing arrives. It has no tag, so the Mac's list
// cannot select it.
private struct ChangesSummary: View {
    let changes: Loaded<GitChanges>?

    var body: some View {
        switch changes {
        case nil:
            EmptyView()
        case .failed(let message):
            Text(message)
                .foregroundStyle(.secondary)
        case .value(let changes):
            HStack {
                if let branch = changes.branch {
                    Label(branch, systemImage: "arrow.triangle.branch")
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 8)
                Text("+\(changes.added)")
                    .foregroundStyle(.green)
                Text("\u{2212}\(changes.removed)")
                    .foregroundStyle(.red)
            }
            .font(.callout)
            .monospacedDigit()
            .accessibilityIdentifier("changes-summary")
        }
    }
}

// FileRoute is a view the iPhone's detail pushes over the session.
enum FileRoute: Hashable {
    case tree
    case file(String)
}

// FileView shows the text of the session's file at path, highlighted, in a
// monospaced font, titled with its name and, on the Mac, the folder that
// holds it. The Mac leaves lines unwrapped and scrolls both ways.
struct FileView: View {
    let store: Store
    let path: String

    var body: some View {
        Group {
            switch store.openFile == path ? store.fileText : nil {
            case nil:
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(let message):
                ContentUnavailableView(
                    "Can’t Open File", systemImage: "exclamationmark.triangle", description: Text(message))
            case .value(let text):
                SourceView(text: text, path: path)
                    .id(path)
            }
        }
        .navigationTitle(URL(filePath: path).lastPathComponent)
#if os(macOS)
        .navigationSubtitle(folder)
#else
        .navigationBarTitleDisplayMode(.inline)
        .task(id: path) { store.showFile(path) }
#endif
    }

#if os(macOS)
    // folder is the absolute path of the folder that holds the file.
    private var folder: String {
        guard let directory = store.selectedSession.flatMap({ store.listing?.sessions[$0]?.directory }) else { return "" }
        return URL(filePath: directory).appending(path: path).deletingLastPathComponent().path
    }
#endif
}
