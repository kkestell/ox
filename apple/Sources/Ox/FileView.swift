import OxKit
import SwiftUI

// FileView is what the file at path holds, or why it can't be shown. It reads
// the file while shown, and keeps what it read while not. Markdown shows as a
// preview unless asSource, which goes to the lines of visit and marks them, and
// does each find once.
struct FileView: View {
    let store: Store
    let path: String
    var shown = true
    let asSource: Bool
    let visit: Visit?
    let find: FileFind?
    @State private var contents: Loaded<FileContents>?
    @WordWrap private var wraps

    var body: some View {
        // A stack, since a task on a Group would restart as its content changes.
        ZStack {
            switch contents {
            case nil: ProgressView()
            case .failed(let message): CannotOpen(message: message)
            case .value(.text(let text)) where isMarkdown(path) && !asSource: MarkdownPreview(text: text)
            case .value(.text(let text)):
                SourceView(text: text, path: path, shown: shown, wraps: wraps, visit: visit, find: find)
            case .value(.image(let data)): FileImageView(data: data)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: shown) {
            guard shown else { return }
            await store.followFile(path) { if $0 != contents { contents = $0 } }
        }
    }
}

// MarkdownPreview is a Markdown file as the chat shows a reply. Text that
// changes takes the place of the last once it is parsed.
private struct MarkdownPreview: View {
    let text: String
    @State private var blocks: [MarkdownBlock] = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(blocks.indices, id: \.self) { BlockView(block: blocks[$0]) }
            }
            .textSelection(.enabled)
            .frame(maxWidth: 800, alignment: .leading)
            .padding()
            .frame(maxWidth: .infinity)
        }
        .task(id: text) {
            let parsed = await parsed(text)
            if !Task.isCancelled { blocks = parsed }
        }
    }
}

@concurrent
private func parsed(_ text: String) async -> [MarkdownBlock] { parseMarkdownFile(text) }

// WordWrap is whether the lines of files wrap, which each device remembers. At
// first they do on iPhone.
@propertyWrapper
struct WordWrap: DynamicProperty {
#if os(iOS)
    @AppStorage("wordWrap") private var wraps = true
#else
    @AppStorage("wordWrap") private var wraps = false
#endif

    var wrappedValue: Bool {
        get { wraps }
        nonmutating set { wraps = newValue }
    }
}

// WrapToggle has the lines of files wrap, or no longer.
struct WrapToggle: View {
    @WordWrap private var wraps

    var body: some View {
        Toggle(isOn: Binding(get: { wraps }, set: { wraps = $0 })) {
            Label("Word Wrap", systemImage: "arrow.turn.down.left")
        }
        .toggleStyle(.button)
        .help("Word Wrap")
        .accessibilityIdentifier("word-wrap")
    }
}

// showsSource is whether the file shows as its source, as far as its name
// tells.
func showsSource(_ path: String, asSource: Bool) -> Bool { !isImage(path) && (asSource || !isMarkdown(path)) }

// PreviewToggle has a Markdown file show its source, or its preview again.
struct PreviewToggle: View {
    let asSource: Bool
    let toggle: () -> Void

    var body: some View {
        let title = asSource ? "Show Preview" : "Show Source"
        Button(action: toggle) {
            Label(title, systemImage: asSource ? "eye" : "chevron.left.forwardslash.chevron.right")
        }
        .help(title)
        .accessibilityIdentifier("preview-toggle")
    }
}

#if os(iOS)
// FilePage is a file as a page of its own, at lines if there are some.
struct FilePage: View {
    let store: Store
    let path: String
    let lines: Lines?
    @State private var asSource: Bool
    @State private var find: FileFind?

    init(store: Store, path: String, lines: Lines?) {
        (self.store, self.path, self.lines) = (store, path, lines)
        _asSource = State(initialValue: lines != nil)
    }

    var body: some View {
        FileView(store: store, path: path, asSource: asSource, visit: lines.map { Visit(lines: $0) }, find: find)
            .toolbar {
                if showsSource(path, asSource: asSource) {
                    ToolbarItem(placement: .topBarTrailing) { WrapToggle() }
                }
                if isMarkdown(path) {
                    ToolbarItem(placement: .topBarTrailing) {
                        PreviewToggle(asSource: asSource) {
                            asSource.toggle()
                            find = nil
                        }
                    }
                }
                if !isImage(path) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Find", systemImage: "magnifyingglass") {
                            find = FileFind(path: path, action: .start, id: (find?.id ?? 0) + 1)
                            asSource = true
                        }
                        .accessibilityIdentifier("find-in-file")
                    }
                }
            }
    }
}
#endif

struct CannotOpen: View {
    let message: String

    var body: some View {
        ContentUnavailableView(
            "Can’t Open File", systemImage: "exclamationmark.triangle", description: Text(message))
    }
}
