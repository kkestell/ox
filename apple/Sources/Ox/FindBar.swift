#if os(macOS)
import OxKit
import SwiftUI

// FindBar finds text in the conversation, over it. It is the system's find bar
// of a text view, in its controls, sizes and keys, which finds only in text
// that its client holds: here oxd finds, and the transcript has a part of it.
struct FindBar: NSViewRepresentable {
    let store: Store
    let find: Find

    func makeNSView(context: Context) -> FindBarView { FindBarView() }

    func updateNSView(_ view: FindBarView, context: Context) { view.show(find, of: store) }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: FindBarView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: 32)
    }
}

final class FindBarView: NSStackView, NSSearchFieldDelegate {
    private let field = FindField()
    private let steps = NSSegmentedControl()
    private var store: Store?
    private var asked = 0
    // before is what had the keyboard's focus as the field took it.
    private weak var before: NSResponder?

    init() {
        super.init(frame: .zero)
        edgeInsets = NSEdgeInsets(top: 0, left: 8, bottom: 0, right: 8)
        field.controlSize = .small
        field.font = .systemFont(ofSize: NSFont.systemFontSize(for: .small))
        field.placeholderString = "Find"
        field.delegate = self
        field.setAccessibilityLabel("Find")
        field.setAccessibilityIdentifier("find")
        steps.segmentCount = 2
        steps.trackingMode = .momentary
        steps.controlSize = .small
        for (i, (symbol, label)) in [("chevron.left", "Find Previous"), ("chevron.right", "Find Next")].enumerated() {
            steps.setImage(NSImage(systemSymbolName: symbol, accessibilityDescription: label), forSegment: i)
            steps.setToolTip(label, forSegment: i)
            steps.setWidth(16, forSegment: i)
        }
        steps.target = self
        steps.action = #selector(step)
        let done = NSButton(title: "Done", target: self, action: #selector(close))
        done.controlSize = .small
        for view in [field, steps, done] { addArrangedSubview(view) }
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ find: Find, of store: Store) {
        self.store = store
        if field.stringValue != find.text { field.stringValue = find.text }
        field.count = find.count
        field.toolTip = find.failure
        steps.isEnabled = find.total > 0
        if find.asked != asked {
            asked = find.asked
            takeFocus()
        }
    }

    // takeFocus has the user type in the field, once it is in the window.
    private func takeFocus() {
        guard let window else { return }
        if field.currentEditor() == nil { before = window.firstResponder }
        window.makeFirstResponder(field)
        field.selectText(nil)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        takeFocus()
    }

    @objc private func step() { store?.stepFind(steps.selectedSegment == 0 ? -1 : 1) }

    // close gives the focus back to what had it.
    @objc private func close() {
        let window = window
        store?.endFind()
        if let view = before as? NSView, view.window === window { window?.makeFirstResponder(view) }
    }

    func controlTextDidChange(_ notification: Notification) { store?.findFor(field.stringValue) }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(insertNewline):
            store?.stepFind(NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? -1 : 1)
        case #selector(cancelOperation): close()
        default: return false
        }
        return true
    }
}

// FindField is a search field with the count of matches at its end, before the
// button that clears it.
private final class FindField: NSSearchField {
    private let label = NSTextField(labelWithString: "")

    override class var cellClass: AnyClass? {
        get { FindFieldCell.self }
        set {}
    }

    init() {
        super.init(frame: .zero)
        label.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize(for: .small), weight: .regular)
        label.textColor = .secondaryLabelColor
        label.setAccessibilityIdentifier("find-count")
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        NSLayoutConstraint.activate([
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -22),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    var count = "" {
        didSet {
            guard count != oldValue else { return }
            label.stringValue = count
            (cell as! FindFieldCell).room = count.isEmpty ? 0 : label.intrinsicContentSize.width + 4
            needsLayout = true
        }
    }

    // A search field has only its own parts.
    override func accessibilityChildren() -> [Any]? {
        (super.accessibilityChildren() ?? []) + NSAccessibility.unignoredChildren(from: [label])
    }
}

private final class FindFieldCell: NSSearchFieldCell {
    // room is what the text leaves for the count.
    var room: CGFloat = 0

    override func searchTextRect(forBounds rect: NSRect) -> NSRect {
        var text = super.searchTextRect(forBounds: rect)
        text.size.width -= room
        return text
    }
}
#endif
