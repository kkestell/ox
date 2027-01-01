#if os(iOS)
import OxKit
import SwiftUI

// FindNavigator has the system's find navigator find text in the conversation,
// while the store has something to find. oxd finds, as the transcript has only
// a part of it.
struct FindNavigator: UIViewRepresentable {
    let store: Store
    let find: Find?

    func makeCoordinator() -> Coordinator { Coordinator(store: store) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.addInteraction(context.coordinator.interaction)
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { context.coordinator.show(find) }

    @MainActor
    final class Coordinator: NSObject, UIFindInteractionDelegate {
        private let store: Store
        private(set) lazy var interaction = UIFindInteraction(sessionDelegate: self)
        private var asked = 0
        private var shown: Find?

        init(store: Store) { self.store = store }

        func show(_ find: Find?) {
            let last = shown
            shown = find
            guard let find else {
                asked = 0
                if last != nil { interaction.dismissFindNavigator() }
                return
            }
            if find.asked != asked {
                asked = find.asked
                interaction.searchText = find.text
                // Once the view is in its window.
                Task { interaction.presentFindNavigator(showingReplace: false) }
            }
            if find != last { interaction.updateResultCount() }
        }

        func findInteraction(_ interaction: UIFindInteraction, sessionFor view: UIView) -> UIFindSession? {
            FoundSession(store: store)
        }

        func findInteraction(_ interaction: UIFindInteraction, didEnd session: UIFindSession) { store.endFind() }
    }
}

// FoundSession gives the navigator what the store finds.
private final class FoundSession: UIFindSession {
    private let store: Store

    init(store: Store) { self.store = store }

    override var resultCount: Int { store.find?.total ?? 0 }

    override var highlightedResultIndex: Int { store.find?.index ?? NSNotFound }

    override var searchResultDisplayStyle: UIFindSession.SearchResultDisplayStyle {
        get { .currentAndTotal }
        set {}
    }

    override func performSearch(query: String, options: UITextSearchOptions?) { store.findFor(query) }

    // The arrows point where the view goes, and older matches are above.
    override func highlightNextResult(in direction: UITextStorageDirection) {
        store.stepFind(direction == .backward ? 1 : -1)
    }

    override func invalidateFoundResults() {}
}
#endif
