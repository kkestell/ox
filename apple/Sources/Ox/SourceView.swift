import Neon
import OxKit
import SwiftUI

// SourceView shows a file's text, read-only and selectable, in a native text
// view. Neon colors only the lines in view as they scroll in, from a
// tree-sitter parse it keeps off the main actor.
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
        textView.string = text
        context.coordinator.highlighter = highlighter(textView, path: path)
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        let textView = scrollView.documentView as! NSTextView
        if textView.string != text { textView.string = text }
    }

    final class Coordinator {
        var highlighter: TextViewHighlighter?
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
        textView.text = text
        context.coordinator.highlighter = highlighter(textView, path: path)
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        if textView.text != text { textView.text = text }
    }

    final class Coordinator {
        var highlighter: TextViewHighlighter?
    }
}
#endif

// highlighter colors a text view for the language of the file at path, or
// is nil without a grammar for it.
@MainActor
private func highlighter(_ textView: TextView, path: String) -> TextViewHighlighter? {
    guard let config = Syntax.configuration(forPath: path) else { return nil }
    return try? TextViewHighlighter(
        textView: textView,
        configuration: .init(
            languageConfiguration: config,
            attributeProvider: { token in
                Syntax.color(for: token.name).map { [.foregroundColor: $0] } ?? [:]
            },
            languageProvider: { Syntax.configuration(for: $0) },
            locationTransformer: { _ in nil }))
}
