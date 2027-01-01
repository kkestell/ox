import OxKit
import SwiftTreeSitter
import SwiftUI

// SourceView is a file's text, read-only and selectable, in the colors of its
// language. The Mac doesn't wrap its lines, and scrolls both ways. It marks the
// lines of visit, and goes to them once for each.
//
// It lays its text out with TextKit 1, a part at a time. A text of 1 MiB shows
// within 30 ms, where TextKit 2 takes a second, or minutes if it is one line.
#if os(macOS)
struct SourceView: NSViewRepresentable {
    let text: String
    let path: String
    // shown is whether the text is on screen. Hidden, it gives up the focus.
    let shown: Bool
    let visit: Visit?

    func makeCoordinator() -> SourceText { SourceText() }

    func makeNSView(context: Context) -> NSScrollView {
        let unbounded = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        let view = NSTextView(usingTextLayoutManager: false)
        view.layoutManager?.allowsNonContiguousLayout = true
        view.isEditable = false
        view.drawsBackground = false
        view.textContainerInset = NSSize(width: 8, height: 12)
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = true
        view.maxSize = unbounded
        view.textContainer?.widthTracksTextView = false
        view.textContainer?.size = unbounded
        view.setAccessibilityIdentifier("source")
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        scroll.isHidden = !shown
        let view = scroll.documentView as! NSTextView
        context.coordinator.show(text, path: path, in: view.textStorage!) { change in
            let (selected, origin) = (view.selectedRange(), scroll.contentView.bounds.origin)
            change()
            view.setSelectedRange(selected.within(view.textStorage!))
            view.scroll(origin)
        }
        context.coordinator.go(to: visit, in: view.textStorage!) { range in
            let (layout, container) = (view.layoutManager!, view.textContainer!)
            // Where a line is depends on all before it.
            layout.ensureLayout(forCharacterRange: NSRange(0..<range.upperBound))
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let lines = layout.boundingRect(forGlyphRange: glyphs, in: container)
            let room = scroll.contentView.bounds.height
            view.scroll(NSPoint(x: 0, y: lines.minY + view.textContainerInset.height - max(0, room - lines.height) / 2))
        }
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: SourceText) { coordinator.stop() }
}

@MainActor private let sourceFont = NSFont.monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
@MainActor private let sourceColor = NSColor.labelColor
@MainActor private let visitColor = NSColor(name: nil) {
    NSColor.systemYellow.withAlphaComponent($0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? 0.22 : 0.4)
}
#else
struct SourceView: UIViewRepresentable {
    let text: String
    let path: String
    let shown: Bool
    let visit: Visit?

    func makeCoordinator() -> SourceText { SourceText() }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: false)
        view.layoutManager.allowsNonContiguousLayout = true
        view.isEditable = false
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        view.accessibilityIdentifier = "source"
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.show(text, path: path, in: view.textStorage) { change in
            let (selected, offset) = (view.selectedRange, view.contentOffset)
            change()
            view.selectedRange = selected.within(view.textStorage)
            view.contentOffset = offset
        }
        context.coordinator.go(to: visit, in: view.textStorage) { range in
            let layout = view.layoutManager
            // Where a line is depends on all before it.
            layout.ensureLayout(forCharacterRange: NSRange(0..<range.upperBound))
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let lines = layout.boundingRect(forGlyphRange: glyphs, in: view.textContainer)
            let insets = view.adjustedContentInset
            let room = view.bounds.height - insets.top - insets.bottom
            let top = lines.minY + view.textContainerInset.top - max(0, room - lines.height) / 2
            let end = view.contentSize.height + insets.bottom - view.bounds.height
            view.contentOffset.y = max(-insets.top, min(top - insets.top, end))
        }
    }

    static func dismantleUIView(_ view: UITextView, coordinator: SourceText) { coordinator.stop() }
}

@MainActor private let sourceFont = UIFont.monospacedSystemFont(
    ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
@MainActor private let sourceColor = UIColor.label
@MainActor private let visitColor = UIColor {
    UIColor.systemYellow.withAlphaComponent($0.userInterfaceStyle == .dark ? 0.22 : 0.4)
}
#endif

private extension NSRange {
    // within is the part of the range that the text has.
    func within(_ text: NSAttributedString) -> NSRange {
        intersection(NSRange(location: 0, length: text.length)) ?? NSRange(location: text.length, length: 0)
    }
}

// SourceText fills a view's text. The first text shows at once, and in color
// once it is parsed. A later one takes its place in color.
@MainActor
final class SourceText {
    private var text: String?
    private var visit: Visit?
    private var coloring: Task<Void, Never>?

    // keepingPlace makes a change of the text, and leaves the view where it was.
    func show(_ new: String, path: String, in storage: NSTextStorage, keepingPlace: @escaping (() -> Void) -> Void) {
        guard new != text else { return }
        let first = text == nil
        text = new
        coloring?.cancel()
        let plain = NSAttributedString(string: new, attributes: [.font: sourceFont, .foregroundColor: sourceColor])
        if first { storage.setAttributedString(plain) }
        coloring = Task {
            let highlights = await highlights(new, path: path)
            guard !Task.isCancelled else { return }
            if !first {
                keepingPlace { storage.setAttributedString(plain) }
                mark(in: storage)
            }
            storage.beginEditing()
            for highlight in highlights {
                guard let color = Syntax.color(for: highlight.name) else { continue }
                storage.addAttribute(.foregroundColor, value: color, range: highlight.range)
            }
            storage.endEditing()
        }
    }

    // go marks the lines of new and, unless it was there before, has scroll
    // show them once the view has its size.
    func go(to new: Visit?, in storage: NSTextStorage, scroll: @escaping (NSRange) -> Void) {
        guard new != visit else { return }
        visit = new
        storage.removeAttribute(.backgroundColor, range: NSRange(0..<storage.length))
        mark(in: storage)
        guard let range = new?.lines.range(in: storage.string) else { return }
        Task { scroll(range) }
    }

    private func mark(in storage: NSTextStorage) {
        guard let range = visit?.lines.range(in: storage.string) else { return }
        storage.addAttribute(.backgroundColor, value: visitColor, range: range)
    }

    func stop() { coloring?.cancel() }
}

// longestColored is how many bytes a line can have for its file to show in
// color. Views draw a line whole, and take seconds for a file of 1 MiB in one.
private let longestColored = 20_000

@concurrent
private func highlights(_ text: String, path: String) async -> [NamedRange] {
    guard let config = Syntax.configuration(forPath: path),
        text.utf8.split(separator: UInt8(ascii: "\n")).allSatisfy({ $0.count <= longestColored })
    else { return [] }
    return await Syntax.highlights(text, config)
}
