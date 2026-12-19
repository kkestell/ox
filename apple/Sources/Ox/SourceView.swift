import OxKit
import SwiftTreeSitter
import SwiftUI

// SourceView shows a file's text, read-only and selectable, in a native text
// view, colored once tree-sitter parses the whole file off the main actor.
#if os(macOS)
struct SourceView: NSViewRepresentable {
    let text: String
    let path: String

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSTextView.scrollableTextView()
        scrollView.drawsBackground = false
        scrollView.hasHorizontalScroller = true
        let textView = scrollView.documentView as! NSTextView
        textView.isEditable = false
        textView.isRichText = false
        textView.drawsBackground = false
        textView.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        textView.textColor = .labelColor
        textView.textContainerInset = NSSize(width: 12, height: 16)
        textView.isHorizontallyResizable = true
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        textView.textContainer?.widthTracksTextView = false
        textView.textContainer?.containerSize = NSSize(
            width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        context.coordinator.show(text, path: path, in: textView)
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        let textView = scrollView.documentView as! NSTextView
        if textView.string != text { context.coordinator.show(text, path: path, in: textView) }
    }

    @MainActor
    final class Coordinator {
        private var highlighting: Task<Void, Never>?

        func show(_ text: String, path: String, in textView: NSTextView) {
            highlighting?.cancel()
            textView.string = text
            highlighting = highlight(textView.textStorage!, path: path)
        }
    }
}
#else
struct SourceView: UIViewRepresentable {
    let text: String
    let path: String

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView(usingTextLayoutManager: true)
        textView.isEditable = false
        textView.backgroundColor = .clear
        textView.font = .monospacedSystemFont(
            ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
        textView.textColor = .label
        textView.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 16, right: 12)
        context.coordinator.show(text, path: path, in: textView)
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        if textView.text != text { context.coordinator.show(text, path: path, in: textView) }
    }

    @MainActor
    final class Coordinator {
        private var highlighting: Task<Void, Never>?

        func show(_ text: String, path: String, in textView: UITextView) {
            highlighting?.cancel()
            textView.text = text
            highlighting = highlight(textView.textStorage, path: path)
        }
    }
}
#endif

// highlight colors storage's text for the language of the file at path.
// Coloring the storage itself, rather than the layout's rendering
// attributes, redraws the text already on screen.
@MainActor
private func highlight(_ storage: NSTextStorage, path: String) -> Task<Void, Never> {
    let text = storage.string
    return Task {
        let highlights = await parse(text, path: path)
        guard !Task.isCancelled, !highlights.isEmpty else { return }
        storage.beginEditing()
        for highlight in highlights {
            guard let color = Syntax.color(for: highlight.name) else { continue }
            storage.addAttribute(.foregroundColor, value: color, range: highlight.range)
        }
        storage.endEditing()
    }
}

@concurrent
private func parse(_ text: String, path: String) async -> [NamedRange] {
    guard let config = Syntax.configuration(forPath: path) else { return [] }
    return await Syntax.highlights(text, config)
}
