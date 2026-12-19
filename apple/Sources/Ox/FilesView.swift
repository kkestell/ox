import OxKit
import SwiftUI

// FileTreeView is the selected session's directory as an outline of folders
// that expand in place and files that open, colored by their Git status,
// headed by its branch and the lines its changes add and remove. Its container
// tells the store when it is on screen, and the store lists it. On the Mac,
// clicking a file shows it in the detail; on iPhone, tapping one pushes it.
// Its rows are laid out as the sessions list's are.
struct FileTreeView: View {
    let store: Store

    @ViewBuilder var body: some View {
#if os(macOS)
        List(selection: selection) { rows }
            .listStyle(.sidebar)
#else
        List { rows }
            .listStyle(.sidebar)
            .contentMargins(.top, 8, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, 44)
            .scrollContentBackground(.hidden)
            .navigationTitle("Files")
            .navigationBarTitleDisplayMode(.inline)
#endif
    }

    @ViewBuilder private var rows: some View {
        if store.selectedSession != nil {
#if os(macOS)
            ChangesSummary(changes: store.changes)
            FolderRows(store: store, path: "", depth: 0)
#else
            Section {
                FolderRows(store: store, path: "", depth: 0)
            } header: {
                ChangesSummary(changes: store.changes)
            }
#endif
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

// FolderRows are the rows of one folder's entries, a step in from its own row
// for each folder above it, with a spinner until it is listed. An open
// folder's rows follow its own.
private struct FolderRows: View {
    let store: Store
    let path: String
    let depth: Int

    var body: some View {
        Group { rows }
#if os(iOS)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
#endif
    }

    @ViewBuilder private var rows: some View {
        switch store.folders[path] {
        case nil:
            ProgressView()
                .controlSize(.small)
                .padding(.leading, indent)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .failed(let message):
            Text(message)
                .foregroundStyle(.secondary)
                .padding(.leading, indent)
        case .value(let entries):
            ForEach(entries, id: \.rowID) { entry in
                let child = path.isEmpty ? entry.name : path + "/" + entry.name
                let status = statuses[child]
                if entry.folder {
                    let open = store.expanded.contains(child)
                    EntryLabel(name: entry.name, status: status, open: open)
                        .padding(.leading, indent)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isButton)
                        .accessibilityValue(open ? "Expanded" : "Collapsed")
                        .accessibilityAction(.default) { toggle(child) }
                        .contentShape(Rectangle())
                        .onTapGesture { toggle(child) }
                    if open {
                        FolderRows(store: store, path: child, depth: depth + 1)
                    }
                } else {
#if os(macOS)
                    EntryLabel(name: entry.name, status: status, open: nil)
                        .padding(.leading, indent)
                        .accessibilityIdentifier("file-\(child)")
                        .tag(child)
#else
                    NavigationLink(value: DetailRoute.file(child)) {
                        EntryLabel(name: entry.name, status: status, open: nil)
                            .padding(.leading, indent)
                    }
                    .navigationLinkIndicatorVisibility(.hidden)
#endif
                }
            }
        }
    }

    private var indent: CGFloat { CGFloat(depth) * childIndent }

    // statuses are the Git statuses of the session's changed files and the
    // folders above them.
    private var statuses: [String: FileStatus] {
        if case .value(let changes) = store.changes { changes.statuses } else { [:] }
    }

    // toggle opens or closes a folder with the timing of the sessions list's
    // groups.
    private func toggle(_ path: String) {
        let closing = store.expanded.contains(path)
        withAnimation(.easeInOut(duration: closing ? 0.225 : 0.3)) {
            store.setExpanded(path, !closing)
        }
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

// EntryLabel is a file's or folder's name, in its Git status's color and
// faded out where the row cuts it short, with its icon in the secondary
// color. A folder's name is followed by the chevron that shows whether it is
// open, as a session's is by its family's.
private struct EntryLabel: View {
    let name: String
    let status: FileStatus?
    // open is whether a folder shows its entries, or nil for a file.
    let open: Bool?

    var body: some View {
        HStack(spacing: 6) {
            Label {
                FadingText(text: name)
                    .foregroundStyle(color)
            } icon: {
                Image(systemName: open == nil ? "doc" : "folder")
                    .foregroundStyle(.secondary)
            }
            if let open {
                Chevron(open: open)
            }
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

// ChangesSummary heads the file tree, styled as a workspace's name heading its
// sessions: the session's branch and the lines its changes add and remove, or
// why they could not be listed. It is absent until the first listing arrives.
// On iPhone it is the section's header. On the Mac it is the first row, which
// has no tag, so the list cannot select it: a Mac sidebar lays out a section
// header past its row's trailing edge, and a row ends its counts where the
// file rows' content ends.
private struct ChangesSummary: View {
    let changes: Loaded<GitChanges>?

    var body: some View {
        switch changes {
        case nil:
            EmptyView()
        case .failed(let message):
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        case .value(let changes):
            HStack {
                if let branch = changes.branch {
                    Label(branch, systemImage: "arrow.triangle.branch")
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Text("+\(changes.added)")
                    .foregroundStyle(.green)
                Text("\u{2212}\(changes.removed)")
                    .foregroundStyle(.red)
            }
            .font(.subheadline.weight(.semibold))
            .monospacedDigit()
            .textCase(nil)
        }
    }
}

// DetailRoute is a view the iPhone's detail pushes over the session.
enum DetailRoute: Hashable {
    case tree
    case file(String)
    case processes
}

// FileView shows the session's file at path as highlighted source or an image,
// titled with its name and, on the Mac, the folder that holds it. The Mac
// leaves source lines unwrapped and scrolls both ways.
struct FileView: View {
    let store: Store
    let path: String

    var body: some View {
        Group {
            switch store.openFile == path ? store.fileContent : nil {
            case nil:
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(let message):
                ContentUnavailableView(
                    "Can’t Open File", systemImage: "exclamationmark.triangle", description: Text(message))
            case .value(.text(let text)):
                SourceView(text: text, path: path)
                    .id(path)
            case .value(.image(let data, _)):
                FileImageView(data: data)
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
    // folder is the absolute path of the folder that holds the file, which
    // is relative to the session's directory or else absolute.
    private var folder: String {
        if path.hasPrefix("/") {
            let parent = path[..<path.lastIndex(of: "/")!]
            return parent.isEmpty ? "/" : String(parent)
        }
        guard let directory = store.selectedSession.flatMap({ store.listing?.sessions[$0]?.directory }) else { return "" }
        return URL(filePath: directory).appending(path: path).deletingLastPathComponent().path
    }
#endif
}
