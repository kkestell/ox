import OxKit
import SwiftUI
#if os(macOS)
import AppKit

// MenuKey is a key the prompt's completion menu can take: Up and Down move
// its highlight, Return and Tab choose, and Escape dismisses it.
enum MenuKey {
    case up, down, accept, dismiss
}

// PromptEditor is the plain-text editor of a prompt. Return submits and
// Shift+Return starts a line; a Return that an input method takes to end a
// composition stays the input method's. menuKey sees Up, Down, Return, Tab,
// and Escape first, and a key it takes does nothing else. Pasting or
// dropping images, or files, attaches them instead of inserting them; text
// and web links paste and drop as text. A click in it calls tapped.
struct PromptEditor: NSViewRepresentable {
    @Binding var text: String
    let submit: () -> Void
    let menuKey: (MenuKey) -> Bool
    let beginAttachment: @MainActor () -> AttachmentCompletion
    let tapped: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let view = PromptTextView()
        view.isRichText = false
        view.importsGraphics = false
        view.allowsUndo = true
        view.drawsBackground = false
        view.font = .preferredFont(forTextStyle: .body)
        view.textContainerInset = .zero
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = false
        view.autoresizingMask = [.width]
        view.textContainer?.widthTracksTextView = true
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        view.string = text
        view.setAccessibilityLabel("Prompt")
        view.setAccessibilityIdentifier("prompt")
        view.delegate = context.coordinator
        view.beginAttachment = { [coordinator = context.coordinator] in coordinator.parent.beginAttachment() }
        view.tapped = { [coordinator = context.coordinator] in coordinator.parent.tapped() }
        view.updateDragTypeRegistration()
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let view = scroll.documentView as? PromptTextView else { return }
        view.isEditable = context.environment.isEnabled
        // A change from outside, such as a send clearing the draft, goes
        // through the text view's editing so its undo stays consistent, and
        // leaves the caret at the end.
        guard view.string != text, !view.hasMarkedText() else { return }
        let all = NSRange(location: 0, length: (view.string as NSString).length)
        if view.shouldChangeText(in: all, replacementString: text) {
            view.replaceCharacters(in: all, with: text)
            view.didChangeText()
        } else {
            view.string = text
        }
        view.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: PromptEditor

        init(_ parent: PromptEditor) {
            self.parent = parent
        }

        func textDidChange(_ notification: Notification) {
            guard let view = notification.object as? NSTextView, view.string != parent.text else { return }
            parent.text = view.string
        }

        func textView(_ view: NSTextView, doCommandBy selector: Selector) -> Bool {
            guard !view.hasMarkedText() else { return false }
            let plainReturn = selector == #selector(NSResponder.insertNewline(_:))
                && NSApp.currentEvent?.modifierFlags.contains(.shift) != true
            let key: MenuKey? = switch selector {
            case #selector(NSResponder.moveUp(_:)): .up
            case #selector(NSResponder.moveDown(_:)): .down
            case #selector(NSResponder.insertTab(_:)): .accept
            case #selector(NSResponder.cancelOperation(_:)): .dismiss
            case _ where plainReturn: .accept
            default: nil
            }
            if let key, parent.menuKey(key) { return true }
            guard plainReturn else { return false }
            parent.submit()
            return true
        }
    }
}

// PromptTextView takes images from a paste or a drop before NSTextView sees
// them, reports clicks, and takes focus when it first appears.
final class PromptTextView: NSTextView {
    var beginAttachment: @MainActor () -> AttachmentCompletion = { { _ in } }
    var tapped: () -> Void = {}
    private var focused = false

    override func mouseDown(with event: NSEvent) {
        tapped()
        super.mouseDown(with: event)
    }

    // Image types make Paste available for a copied image.
    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
        super.readablePasteboardTypes + pasteImageTypes.map { NSPasteboard.PasteboardType($0) }
    }

    override func paste(_ sender: Any?) {
        guard let images = imageData(from: .general) else {
            super.paste(sender)
            return
        }
        let finish = beginAttachment()
        finish(images)
    }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        guard let images = imageData(from: sender.draggingPasteboard) else { return super.performDragOperation(sender) }
        let finish = beginAttachment()
        finish(images)
        return true
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, !focused else { return }
        focused = true
        window.makeFirstResponder(self)
    }
}

// imageData reads the images a paste or drop attaches, as pasteContent
// decides: the files the pasteboard names, or each item's image, TIFF as PNG.
// It is nil for a paste of text.
@MainActor
func imageData(from pasteboard: NSPasteboard) -> Result<[Data], AttachError>? {
    let items = pasteboard.pasteboardItems ?? []
    switch pasteContent(items.map { $0.types.map(\.rawValue) }) {
    case .files:
        let files = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
        return imageData(from: files ?? [])
    case .images(let types):
        var images: [Data] = []
        for case let (item, type?) in zip(items, types) {
            guard var data = item.data(forType: NSPasteboard.PasteboardType(type)) else { return .failure(.notImages) }
            if type == NSPasteboard.PasteboardType.tiff.rawValue {
                guard let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else {
                    return .failure(.notImages)
                }
                data = png
            }
            images.append(data)
        }
        return .success(images)
    case .text:
        return nil
    }
}

#else
import UIKit

// UIKit handles multiline typing and text paste. Image paste attaches to the
// prompt instead of putting an attachment into the text buffer. Escape on a
// hardware keyboard calls stop. A tap in it calls tapped.
struct PromptEditor: UIViewRepresentable {
    @Binding var text: String
    let stop: () -> Void
    let beginAttachment: @MainActor () -> AttachmentCompletion
    let tapped: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> PromptTextView {
        let view = PromptTextView()
        view.backgroundColor = .clear
        view.accessibilityLabel = "Prompt"
        view.accessibilityIdentifier = "prompt"
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.text = text
        view.delegate = context.coordinator
        view.beginAttachment = beginAttachment
        view.stop = stop
        // The recognizer watches taps alongside the text view's own, and
        // takes none from them.
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap))
        tap.cancelsTouchesInView = false
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        return view
    }

    func updateUIView(_ view: PromptTextView, context: Context) {
        context.coordinator.parent = self
        view.beginAttachment = beginAttachment
        view.stop = stop
        view.isEditable = context.environment.isEnabled
        // A change from outside leaves the caret at the end.
        if view.text != text, view.markedTextRange == nil {
            view.text = text
            view.selectedRange = NSRange(location: (text as NSString).length, length: 0)
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: PromptEditor

        init(_ parent: PromptEditor) {
            self.parent = parent
        }

        func textViewDidChange(_ textView: UITextView) {
            if textView.text != parent.text { parent.text = textView.text }
        }

        @objc func tap() {
            parent.tapped()
        }

        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }
}

final class PromptTextView: UITextView {
    var beginAttachment: @MainActor () -> AttachmentCompletion = { { _ in } }
    var stop: () -> Void = {}

    override var keyCommands: [UIKeyCommand]? {
        let escape = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(escape))
        escape.wantsPriorityOverSystemBehavior = true
        return (super.keyCommands ?? []) + [escape]
    }

    @objc private func escape() {
        stop()
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isEditable, UIPasteboard.general.hasImages { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        let board = UIPasteboard.general
        if board.hasStrings || !board.hasImages {
            super.paste(sender)
            return
        }
        let images = board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier("public.image") }
        attachImages(from: images, to: beginAttachment())
    }
}
#endif
