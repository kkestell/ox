import OxKit
import SwiftUI

// FileView is what the file at path holds, or why it can't be shown. It reads
// the file while shown, and keeps what it read while not.
struct FileView: View {
    let store: Store
    let path: String
    var shown = true
    @State private var contents: Loaded<FileContents>?

    var body: some View {
        // A stack, since a task on a Group would restart as its content changes.
        ZStack {
            switch contents {
            case nil: ProgressView()
            case .failed(let message): CannotOpen(message: message)
            case .value(.text(let text)): SourceView(text: text, path: path, shown: shown)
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

struct CannotOpen: View {
    let message: String

    var body: some View {
        ContentUnavailableView(
            "Can’t Open File", systemImage: "exclamationmark.triangle", description: Text(message))
    }
}
