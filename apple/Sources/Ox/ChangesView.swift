import OxKit
import SwiftUI

// ChangesView shows what changed in the checkout the selected session works
// in: the files that differ, each of which opens to its diff.
struct ChangesView: View {
    let store: Store

    var body: some View {
        if let session = store.selectedSession, let directory = store.listing?.sessions[session]?.directory {
            DirectoryChanges(store: store, directory: directory)
                // What is open on one session stays with it.
                .id(session)
        }
    }
}

// DirectoryChanges shows what changed in the checkout that directory is in.
struct DirectoryChanges: View {
    let store: Store
    let directory: String
    // subtitle is what an iPhone's title bar says under the title, if not the
    // checkout's branch.
    var subtitle: String? = nil
    // surveyed is the directory oxd last looked at. Until it first has, what is
    // known can be old, and would open the wrong comparison.
    @State private var surveyed: String?

    var body: some View {
        // A stack, since a task on a Group would restart as its content changes.
        ZStack {
            if surveyed == nil {
                ProgressView()
            } else if let place = store.place(of: directory) {
                CheckoutChanges(store: store, place: place).id(place.checkout.path)
            } else if surveyed == directory {
                ContentUnavailableView(
                    "No Git Repository", systemImage: "arrow.triangle.branch",
                    description: Text("\(directory) is not in one."))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
#if os(iOS)
        .navigationSubtitle(subtitle ?? store.place(of: directory)?.checkout.head ?? "")
#endif
        .task(id: directory) { await store.survey([directory]) { surveyed = directory } }
    }
}

private struct CheckoutChanges: View {
    let store: Store
    let place: Place
    @State private var comparison: Comparison

    init(store: Store, place: Place) {
        self.store = store
        self.place = place
        _comparison = State(initialValue: place.firstComparison)
    }

    var body: some View {
        VStack(spacing: 8) {
#if os(macOS)
            // An iPhone's title bar has the branch.
            Label(place.checkout.head, systemImage: "arrow.triangle.branch")
                .lineLimit(1)
                .truncationMode(.middle)
                .help(place.checkout.head)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
#endif
            Picker("Compare", selection: $comparison) {
                Text("Uncommitted").tag(Comparison.uncommitted)
                Text("Branch").tag(Comparison.branch)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 16)
            if comparison == .branch, let unmerged = place.unmerged {
                Note(unmerged).padding(.horizontal, 16)
            }
            ChangedFiles(store: store, checkout: place.checkout.path, comparison: comparison, none: none)
                .id(comparison)
        }
        .padding(.top, 8)
    }

    // none is what to say when no file differs.
    private var none: String {
        switch comparison {
        case .uncommitted: "No Uncommitted Changes"
        case .branch: place.base.map { "Nothing to Merge into \($0)" } ?? "No Base Branch"
        }
    }
}

private struct ChangedFiles: View {
    let store: Store
    let checkout: String
    let comparison: Comparison
    let none: String
    @State private var files: Loaded<[ChangedFile]>?

    var body: some View {
        ZStack {
            switch files {
            case nil: ProgressView()
            case .failed(let message): Note(message).padding(16)
            case .value([]): ContentUnavailableView(none, systemImage: "arrow.triangle.branch")
            case .value(let files):
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(files, id: \.path) { file in
                            ChangedFileRow(store: store, checkout: checkout, comparison: comparison, file: file)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
                }
                .accessibilityLabel("Changed files")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await store.followChanges(in: checkout, comparison) { files = $0 } }
    }
}

private struct ChangedFileRow: View {
    let store: Store
    let checkout: String
    let comparison: Comparison
    let file: ChangedFile
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.disclosure(opening: !open)) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    icon
                    // The folder gives way first, as the name tells files apart.
                    Text(name).fontWeight(.medium).layoutPriority(1)
                    Text(folder).foregroundStyle(.secondary).truncationMode(.middle)
                    Spacer(minLength: 0)
                    if let lines = file.lines { LineCounts(lines: lines).layoutPriority(2) }
                    Chevron(open: open).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                .frame(minHeight: rowHeight)
                .contentShape(Rectangle())
            }
            .font(.tool)
            .buttonStyle(.disclosure)
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .help(file.from.map { "\($0) → \(file.path)" } ?? file.path)
            if open {
                ChangedFileBody(store: store, checkout: checkout, comparison: comparison, file: file)
                    .padding(.bottom, 8)
            }
        }
    }

    private var name: String { URL(filePath: file.path).lastPathComponent }
    private var folder: String { String(file.path.dropLast(name.count + 1)) }

    @ViewBuilder private var icon: some View {
        switch file.change {
        case .added:
            Image(systemName: "plus.square").foregroundStyle(AdaptiveColor.added).accessibilityLabel("Added")
        case .deleted:
            Image(systemName: "minus.square").foregroundStyle(AdaptiveColor.error).accessibilityLabel("Deleted")
        case .modified:
            Image(systemName: "dot.square").foregroundStyle(.secondary).accessibilityLabel("Modified")
        }
    }

#if os(macOS)
    private let rowHeight: CGFloat = 32
#else
    private let rowHeight: CGFloat = 44
#endif
}

private struct LineCounts: View {
    let lines: ChangedFile.Lines

    var body: some View {
        HStack(spacing: 6) {
            if lines.added > 0 { Text(verbatim: "+\(lines.added)").foregroundStyle(AdaptiveColor.added) }
            if lines.removed > 0 { Text(verbatim: "−\(lines.removed)").foregroundStyle(AdaptiveColor.error) }
        }
        .monospacedDigit()
    }
}

private struct ChangedFileBody: View {
    let store: Store
    let checkout: String
    let comparison: Comparison
    let file: ChangedFile
    @State private var diff: Loaded<FileDiff>?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let from = file.from { Note("Moved from \(from)") }
            switch diff {
            case nil: EmptyView()
            case .failed(let message): Note(message)
            case .value(let diff):
                if !diff.hunks.isEmpty {
                    DiffBox(hunks: diff.hunks.map(\.diffLines), whole: true).textSelection(.enabled)
                } else if file.from == nil {
                    Note(file.lines == nil ? "Binary file" : "No lines differ")
                }
                if diff.cut { Note("The rest is too long to show.") }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: file.from) {
            await store.followDiff(in: checkout, comparison, path: file.path, from: file.from) { diff = $0 }
        }
    }
}

private struct Note: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
