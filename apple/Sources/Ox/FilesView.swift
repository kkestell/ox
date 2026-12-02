import OxKit
import SwiftUI

// FileTreeView is the selected session's directory as an outline of folders
// that expand in place and files that open. It lists the directory again
// each time it appears and when the selection changes. On the Mac, clicking
// a file shows it in the detail; on iPhone, tapping one pushes it.
struct FileTreeView: View {
    let store: Store

    var body: some View {
#if os(macOS)
        List(selection: selection) { rows }
            .listStyle(.sidebar)
            .task(id: store.selection) { store.refreshFiles() }
#else
        List { rows }
            .navigationTitle("Files")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: store.selection) { store.refreshFiles() }
#endif
    }

    @ViewBuilder private var rows: some View {
        if store.selection != nil {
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
                if entry.folder {
                    DisclosureGroup(isExpanded: expanded(child)) {
                        FolderRows(store: store, path: child)
                    } label: {
#if os(macOS)
                        // Clicking anywhere on a folder's row opens or
                        // closes it, as its disclosure arrow does.
                        EntryLabel(name: entry.name, systemImage: "folder")
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                            .onTapGesture { expanded(child).wrappedValue.toggle() }
#else
                        EntryLabel(name: entry.name, systemImage: "folder")
#endif
                    }
                } else {
#if os(macOS)
                    EntryLabel(name: entry.name, systemImage: "doc")
                        .tag(child)
#else
                    NavigationLink(value: FileRoute.file(child)) {
                        EntryLabel(name: entry.name, systemImage: "doc")
                    }
#endif
                }
            }
        }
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

// EntryLabel is a file's or folder's name with its icon in the secondary
// color.
private struct EntryLabel: View {
    let name: String
    let systemImage: String

    var body: some View {
        Label {
            Text(name)
        } icon: {
            Image(systemName: systemImage)
                .foregroundStyle(.secondary)
        }
    }
}

// FileRoute is a view the iPhone's detail pushes over the session.
enum FileRoute: Hashable {
    case tree
    case file(String)
}

// FileView shows the text of the session's file at path, unwrapped, in a
// monospaced font, scrolling both ways, titled with its name and, on the
// Mac, the folder that holds it.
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
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: text)
                        .font(.body.monospaced())
                        .textSelection(.enabled)
                        .fixedSize()
                        .padding()
                }
                .defaultScrollAnchor(.topLeading)
            }
        }
        .navigationTitle((path as NSString).lastPathComponent)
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
        guard let directory = store.selection.flatMap({ store.listing?.sessions[$0]?.directory }) else { return "" }
        return ((directory as NSString).appendingPathComponent(path) as NSString).deletingLastPathComponent
    }
#endif
}
