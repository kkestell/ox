import OxKit
import SwiftTreeSitter
import SwiftUI

// SourceView is a file's text, read-only and selectable, in the colors of its
// language, with its lines numbered. Lines that don't wrap scroll sideways. It
// marks the lines of visit, and goes to them once for each, and has the
// system's own bar do each find once.
//
// It lays its text out with TextKit 1, a part at a time. A text of 1 MiB shows
// within 30 ms, where TextKit 2 takes a second, or minutes if it is one line.
#if os(macOS)
struct SourceView: NSViewRepresentable {
    let text: String
    let path: String
    // shown is whether the text is on screen. Hidden, it gives up the focus.
    let shown: Bool
    let wraps: Bool
    let visit: Visit?
    let find: FileFind?

    func makeCoordinator() -> SourceText { SourceText() }

    func makeNSView(context: Context) -> SourceScrollView {
        let view = NSTextView(usingTextLayoutManager: false)
        view.layoutManager?.allowsNonContiguousLayout = true
        view.isEditable = false
        view.drawsBackground = false
        view.textContainerInset = NSSize(width: 0, height: 12)
        view.isVerticallyResizable = true
        view.maxSize = unbounded
        view.usesFindBar = true
        view.isIncrementalSearchingEnabled = true
        view.setAccessibilityIdentifier("source")
        let scroll = SourceScrollView()
        scroll.documentView = view
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        let numbers = LineNumbers(scrollView: scroll, orientation: .verticalRuler)
        numbers.clientView = view
        numbers.clipsToBounds = true
        scroll.verticalRulerView = numbers
        scroll.hasVerticalRuler = true
        scroll.rulersVisible = true
        return scroll
    }

    func updateNSView(_ scrollView: SourceScrollView, context: Context) {
        scrollView.isHidden = !shown
        let view = scrollView.documentView as! NSTextView
        let (layout, container) = (view.layoutManager!, view.textContainer!)
        let numbers = scrollView.verticalRulerView as! LineNumbers
        let inset = view.textContainerInset.height
        // covered is how much of the text's top the find bar is over, as the
        // numbers are over its left.
        var covered: CGFloat { scrollView.contentView.contentInsets.top }
        func scroll(to y: CGFloat, x: CGFloat) {
            view.scroll(NSPoint(x: x, y: y + inset - covered))
            numbers.needsDisplay = true
        }
        func keepPlace(_ change: () -> Void) {
            let (selected, origin) = (view.selectedRange(), scrollView.contentView.bounds.origin)
            let top = origin.y + covered - inset
            let row = top > 0 ? layout.row(at: top, in: container) : nil
            change()
            view.setSelectedRange(selected.within(view.textStorage!))
            scroll(to: row.map(layout.top) ?? top, x: origin.x)
        }
        func fit() {
            guard container.widthTracksTextView else { return }
            view.setFrameSize(NSSize(width: scrollView.contentSize.width - numbers.ruleThickness, height: view.frame.height))
        }
        context.coordinator.show(text, path: path, in: view.textStorage!, keepingPlace: keepPlace) { lines in
            numbers.lines = lines
            fit()
        }
        context.coordinator.wrap(wraps) {
            keepPlace {
                view.isHorizontallyResizable = !wraps
                view.autoresizingMask = wraps ? .width : []
                container.widthTracksTextView = wraps
                fit()
                container.size = wraps ? NSSize(width: view.frame.width, height: unbounded.height) : unbounded
            }
        }
        context.coordinator.go(to: visit, in: view.textStorage!) { range in
            scrollView.inWindow {
                scrollView.tile()
                let lines = layout.frame(of: range, in: container)
                let room = scrollView.contentView.bounds.height - covered
                scroll(to: lines.minY - max(0, room - lines.height) / 2, x: -numbers.ruleThickness)
            }
        }
        context.coordinator.find(find) { action in
            scrollView.inWindow {
                // It finds on from the selection, or from what shows if that
                // doesn't.
                let glyphs = layout.glyphRange(forBoundingRect: view.visibleRect, in: container)
                let shown = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
                if action == .start, !shown.contains(view.selectedRange().location) {
                    view.setSelectedRange(NSRange(location: shown.location, length: 0))
                }
                view.perform(action)
            }
        }
    }

    static func dismantleNSView(_ view: SourceScrollView, coordinator: SourceText) { coordinator.stop() }
}

private extension NSTextView {
    func perform(_ action: FileFind.Action) {
        let find: NSTextFinder.Action
        switch action {
        case .start: find = .showFindInterface
        case .next: find = .nextMatch
        case .previous: find = .previousMatch
        case .useSelection: find = .setSearchString
        case .jumpToSelection: return centerSelectionInVisibleArea(nil)
        }
        let item = NSMenuItem()
        item.tag = find.rawValue
        performTextFinderAction(item)
    }
}

private let unbounded = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)

// SourceScrollView draws the numbers of its lines again as it scrolls, and has
// its find bar give the focus back to what had it.
final class SourceScrollView: NSScrollView {
    private weak var before: NSResponder?
    private var waiting: [() -> Void] = []

    // inWindow acts once the view is in its window.
    fileprivate func inWindow(_ act: @escaping () -> Void) {
        if window != nil { act() } else { waiting.append(act) }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard window != nil else { return }
        let acts = waiting
        waiting = []
        Task { for act in acts { act() } }
    }

    // The system's bar can give the focus to the prompt instead, before it goes.
    override var isFindBarVisible: Bool {
        didSet {
            if isFindBarVisible {
                before = window?.firstResponder
            } else if let view = before as? NSView, view.window === window {
                window?.makeFirstResponder(view)
            }
        }
    }

    override func reflectScrolledClipView(_ clip: NSClipView) {
        super.reflectScrolledClipView(clip)
        verticalRulerView?.needsDisplay = true
    }
}

// LineNumbers are the numbers of a text view's lines, left of them.
private final class LineNumbers: NSRulerView {
    var lines = SourceLines("") {
        didSet {
            ruleThickness = ceil(numberWidth(lines)) + 24
            needsDisplay = true
        }
    }

    // Without the lines of a ruler, and over the text that scrolls sideways.
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        dirtyRect.fill()
        drawHashMarksAndLabels(in: dirtyRect)
    }

    override func drawHashMarksAndLabels(in rect: NSRect) {
        guard let view = clientView as? NSTextView, let layout = view.layoutManager else { return }
        let inset = view.textContainerInset.height
        let shown = convert(rect, to: view)
        for (number, row) in layout.numbered(lines, from: shown.minY - inset, to: shown.maxY - inset) {
            let y = convert(NSPoint(x: 0, y: row.minY + inset), from: view).y
            drawNumber(number, endingAt: bounds.maxX - 12, y: y)
        }
    }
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
    let wraps: Bool
    let visit: Visit?
    let find: FileFind?

    func makeCoordinator() -> SourceText { SourceText() }

    func makeUIView(context: Context) -> SourceScrollView { SourceScrollView() }

    func updateUIView(_ scrollView: SourceScrollView, context: Context) {
        let view = scrollView.text
        let (layout, container) = (view.layoutManager, view.textContainer)
        let inset = view.textContainerInset.top
        // The view goes back to where it was as it lays text out, so that comes
        // first.
        func scroll(to y: CGFloat) {
            let insets = view.adjustedContentInset
            layout.ensureLayout(
                forBoundingRect: CGRect(x: 0, y: y, width: container.size.width, height: view.bounds.height), in: container)
            view.layoutIfNeeded()
            let end = view.contentSize.height + insets.bottom - view.bounds.height
            view.contentOffset.y = max(-insets.top, min(y + inset - insets.top, end))
        }
        func keepPlace(_ change: () -> Void) {
            let selected = view.selectedRange
            let top = view.contentOffset.y + view.adjustedContentInset.top - inset
            let row = top > 0 ? layout.row(at: top, in: container) : nil
            change()
            view.selectedRange = selected.within(view.textStorage)
            scroll(to: row.map(layout.top) ?? top)
        }
        context.coordinator.show(
            text, path: path, in: view.textStorage, keepingPlace: keepPlace, number: scrollView.number)
        context.coordinator.wrap(wraps) {
            keepPlace {
                scrollView.wraps = wraps
                scrollView.layoutIfNeeded()
            }
        }
        context.coordinator.go(to: visit, in: view.textStorage) { range in
            scrollView.inWindow {
                scrollView.layoutIfNeeded()
                let lines = layout.frame(of: range, in: container)
                let insets = view.adjustedContentInset
                scroll(to: lines.minY - max(0, view.bounds.height - insets.top - insets.bottom - lines.height) / 2)
            }
        }
        context.coordinator.find(find) { _ in
            scrollView.inWindow { view.findInteraction?.presentFindNavigator(showingReplace: false) }
        }
    }

    static func dismantleUIView(_ view: SourceScrollView, coordinator: SourceText) { coordinator.stop() }
}

// SourceScrollView scrolls a file's text sideways, which a UITextView can't.
// That is as wide as its longest line, and keeps its numbers at the left edge.
final class SourceScrollView: UIScrollView, UITextViewDelegate {
    fileprivate let text = SourceTextView(usingTextLayoutManager: false)
    private let numbers: LineNumbers
    private var longest: CGFloat = 0
    private var waiting: [() -> Void] = []

    fileprivate var wraps = true {
        didSet {
            contentOffset.x = 0
            setNeedsLayout()
        }
    }

    init() {
        numbers = LineNumbers(text)
        super.init(frame: .zero)
        contentInsetAdjustmentBehavior = .never
        text.layoutManager.allowsNonContiguousLayout = true
        text.isEditable = false
        text.backgroundColor = .clear
        text.alwaysBounceVertical = true
        text.isFindInteractionEnabled = true
        text.accessibilityIdentifier = "source"
        text.delegate = self
        addSubview(text)
        addSubview(numbers)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // inWindow acts once the view is in its window.
    fileprivate func inWindow(_ act: @escaping () -> Void) {
        if window != nil { act() } else { waiting.append(act) }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { return }
        let acts = waiting
        waiting = []
        Task { for act in acts { act() } }
    }

    // number takes where the lines of the text are.
    fileprivate func number(_ lines: SourceLines) {
        numbers.lines = lines
        longest = ceil(width(ofLongest: lines, in: text.text))
        let width = ceil(numberWidth(lines)) + 20
        numbers.frame.size.width = width
        text.textContainerInset = UIEdgeInsets(top: 12, left: width, bottom: 12, right: 12)
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let insets = text.textContainerInset
        let around = insets.left + insets.right + 2 * text.textContainer.lineFragmentPadding
        let width = wraps ? bounds.width : max(bounds.width, longest + around)
        let size = CGSize(width: width, height: bounds.height)
        if text.frame.size != size {
            text.frame = CGRect(origin: .zero, size: size)
            contentSize = size
        }
        numbers.frame.origin.x = contentOffset.x
        numbers.frame.size.height = bounds.height
        numbers.setNeedsDisplay()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { numbers.setNeedsDisplay() }

    // reveal scrolls sideways to a place in the text, clear of the numbers.
    fileprivate func reveal(_ place: CGRect) {
        let left = numbers.frame.width
        if place.minX < contentOffset.x + left || place.maxX > contentOffset.x + bounds.width {
            let x = place.midX - (left + bounds.width) / 2
            setContentOffset(CGPoint(x: max(0, min(x, contentSize.width - bounds.width)), y: 0), animated: true)
        }
    }
}

// SourceTextView has the view it is in go to what the system finds in it.
private final class SourceTextView: UITextView {
    override func scrollRangeToVisible(_ range: NSRange) {
        super.scrollRangeToVisible(range)
        let glyphs = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        let place = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer)
        (superview as? SourceScrollView)?.reveal(place.offsetBy(dx: textContainerInset.left, dy: 0))
    }
}

// width is that of the line with the most characters, as far as text that wide
// can be drawn. What is wider wraps.
@MainActor
private func width(ofLongest lines: SourceLines, in text: String) -> CGFloat {
    let text = text as NSString
    let ends = lines.starts.dropFirst() + [text.length]
    guard let (start, end) = zip(lines.starts, ends).max(by: { $0.1 - $0.0 < $1.1 - $1.0 }) else { return 0 }
    let line = text.substring(with: NSRange(start..<min(end, start + longestColored))) as NSString
    return line.size(withAttributes: [.font: sourceFont]).width
}

// LineNumbers are the numbers of a text view's lines, over its left edge.
private final class LineNumbers: UIView {
    var lines = SourceLines("")
    private let text: UITextView

    init(_ text: UITextView) {
        self.text = text
        super.init(frame: .zero)
        backgroundColor = .systemBackground
        isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func draw(_ rect: CGRect) {
        let top = text.contentOffset.y - text.textContainerInset.top
        for (number, row) in text.layoutManager.numbered(lines, from: top + rect.minY, to: top + rect.maxY) {
            drawNumber(number, endingAt: bounds.maxX - 8, y: row.minY - top)
        }
    }
}

@MainActor private let sourceFont = UIFont.monospacedSystemFont(
    ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
@MainActor private let sourceColor = UIColor.label
@MainActor private let visitColor = UIColor {
    UIColor.systemYellow.withAlphaComponent($0.userInterfaceStyle == .dark ? 0.22 : 0.4)
}
#endif

@MainActor private var numberLook: [NSAttributedString.Key: Any] {
#if os(macOS)
    [.font: sourceFont, .foregroundColor: NSColor.secondaryLabelColor]
#else
    [.font: sourceFont, .foregroundColor: UIColor.secondaryLabel]
#endif
}

// numberWidth is the width of the last line's number.
@MainActor
private func numberWidth(_ lines: SourceLines) -> CGFloat {
    (String(repeating: "0", count: String(lines.count).count) as NSString).size(withAttributes: numberLook).width
}

@MainActor
private func drawNumber(_ number: Int, endingAt x: CGFloat, y: CGFloat) {
    let text = String(number) as NSString
    text.draw(at: CGPoint(x: x - text.size(withAttributes: numberLook).width, y: y), withAttributes: numberLook)
}

private extension NSLayoutManager {
    // numbered are the lines that begin between two heights of the text, by
    // their numbers, and the one that goes on there from above, each with its
    // first row.
    func numbered(_ lines: SourceLines, from top: CGFloat, to bottom: CGFloat) -> [(number: Int, row: CGRect)] {
        guard let container = textContainers.first, numberOfGlyphs > 0 else { return [(1, extraLineFragmentRect)] }
        var numbered: [(Int, CGRect)] = []
        for line in lines.line(at: row(at: top, in: container).character)..<lines.count {
            let row = lineFragmentRect(forGlyphAt: glyphIndexForCharacter(at: lines.starts[line]), effectiveRange: nil)
            guard row.minY < bottom else { break }
            numbered.append((line + 1, row))
        }
        return numbered
    }

    // row is the row at a height of the text: its first character, and how much
    // of it is above that height.
    func row(at y: CGFloat, in container: NSTextContainer) -> (character: Int, hidden: CGFloat) {
        let glyph = glyphIndex(for: CGPoint(x: 0, y: max(0, y)), in: container)
        let row = lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        return (characterIndexForGlyph(at: glyph), max(0, y - row.minY))
    }

    // top is the height that row has now, or the last row if it is gone.
    func top(of row: (character: Int, hidden: CGFloat)) -> CGFloat {
        let character = min(row.character, textStorage!.length - 1)
        guard character >= 0 else { return 0 }
        // Where a row is depends on all before it.
        ensureLayout(forCharacterRange: NSRange(0...character))
        let now = lineFragmentRect(forGlyphAt: glyphIndexForCharacter(at: character), effectiveRange: nil)
        return now.minY + min(row.hidden, now.height)
    }

    func frame(of range: NSRange, in container: NSTextContainer) -> CGRect {
        ensureLayout(forCharacterRange: NSRange(0..<range.upperBound))
        return boundingRect(forGlyphRange: glyphRange(forCharacterRange: range, actualCharacterRange: nil), in: container)
    }
}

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
    private var wraps: Bool?
    private var visit: Visit?
    private var found: FileFind?
    private var coloring: Task<Void, Never>?

    // number takes where the lines of a text that shows are. keepingPlace makes
    // a change, which has the text laid out again, and leaves the reader at the
    // same row.
    func show(
        _ new: String, path: String, in storage: NSTextStorage, keepingPlace: @escaping (() -> Void) -> Void,
        number: @escaping (SourceLines) -> Void
    ) {
        guard new != text else { return }
        let first = text == nil
        text = new
        coloring?.cancel()
        let plain = NSAttributedString(string: new, attributes: [.font: sourceFont, .foregroundColor: sourceColor])
        if first {
            storage.setAttributedString(plain)
            number(SourceLines(new))
        }
        coloring = Task {
            let highlights = await highlights(new, path: path)
            guard !Task.isCancelled else { return }
            keepingPlace {
                if !first {
                    storage.setAttributedString(plain)
                    number(SourceLines(new))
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
    }

    // go marks the lines of new and, unless it was there before, has scroll
    // show them.
    func go(to new: Visit?, in storage: NSTextStorage, scroll: @escaping (NSRange) -> Void) {
        guard new != visit else { return }
        visit = new
        storage.removeAttribute(.backgroundColor, range: NSRange(0..<storage.length))
        mark(in: storage)
        guard let range = new?.lines.range(in: storage.string) else { return }
        Task { scroll(range) }
    }

    // wrap has change make the lines wrap or not, if they don't yet.
    func wrap(_ new: Bool, change: () -> Void) {
        guard new != wraps else { return }
        wraps = new
        change()
    }

    // find does each find once.
    func find(_ new: FileFind?, act: @escaping (FileFind.Action) -> Void) {
        guard new != found else { return }
        found = new
        if let new { Task { act(new.action) } }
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
