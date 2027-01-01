import OxKit
import SwiftUI

// SearchResultsView lists what the user's search finds in place of the
// sessions: the titles, then the conversations, each with what was said around
// the words.
struct SearchResultsView: View {
    let store: Store

    var body: some View {
        let results = store.searchResults
        let words = store.search?.words ?? []
        let open = store.openResult?.item
        List(selection: Binding(get: { store.openResult }, set: { store.open(result: $0) })) {
            section("Titles", results.titles, words: words, open: open)
            section("Conversations", results.conversations, words: words, open: open)
        }
        .overlay {
            if let failure = store.search?.failure {
                message("Can’t search conversations. \(failure)")
            } else if results.isEmpty, store.search?.isAnswered == true {
                message("No Results")
            }
        }
    }

    private func message(_ text: String) -> some View {
        Text(text).foregroundStyle(.secondary).multilineTextAlignment(.center).padding()
    }

    @ViewBuilder private func section(
        _ title: String, _ results: [SearchResult], words: [String], open: Selection?
    ) -> some View {
        if !results.isEmpty {
            Text(title)
                .textCase(.uppercase).tracking(0.5)
                .font(headingFont.weight(.medium))
                .foregroundStyle(AdaptiveColor.heading)
                .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
                .padding(.top, 6)
                .accessibilityLabel(title)
                .accessibilityAddTraits(.isHeader)
                .selectionDisabled()
                .sidebarRow(selected: false)
            ForEach(results) { result in
                let content = ResultRow(result: result, words: words)
#if os(macOS)
                content
                    .tag(result.id)
                    .sidebarRow(selected: result.item == open)
#else
                NavigationLink(value: result.id) { content }
                    .navigationLinkIndicatorVisibility(.hidden)
                    .listRowInsets(EdgeInsets(top: 0, leading: rowInset, bottom: 0, trailing: rowInset))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden, edges: .top)
                    .listRowSeparator(.visible, edges: .bottom)
#endif
            }
        }
    }
}

// ResultRow is a result: its title and workspace, and what was said, if that
// is what it was found for. An iPhone gives each the width of the screen.
private struct ResultRow: View {
    let result: SearchResult
    let words: [String]

    var body: some View {
        content
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("result-\(result.item.chat)")
    }

#if os(macOS)
    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                lead.frame(width: leadWidth)
                title.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 4) {
                    if archived { Image(systemName: "archivebox").accessibilityLabel("Archived") }
                    Text(result.place).lineLimit(1)
                }
                .font(.subheadline)
                .foregroundStyle(AdaptiveColor.secondary)
            }
            .font(rowFont)
            .frame(minHeight: rowHeight)
            if let excerpt {
                excerpt.font(.callout).foregroundStyle(AdaptiveColor.secondary).lineLimit(2)
                    .padding(.leading, leadWidth + 6)
                    .padding(.bottom, 8)
            }
        }
    }
#else
    private var content: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            lead.frame(width: 12).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
            VStack(alignment: .leading, spacing: 4) {
                title.font(.headline).lineLimit(1)
                if let excerpt {
                    excerpt.font(.subheadline).foregroundStyle(AdaptiveColor.secondary).lineLimit(3)
                }
                HStack(spacing: 4) {
                    Text(result.place).lineLimit(1)
                    if archived {
                        Text(verbatim: "·")
                        Image(systemName: "archivebox").accessibilityHidden(true)
                        Text("Archived")
                    }
                }
                .font(.footnote)
                .foregroundStyle(AdaptiveColor.heading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 12)
    }
#endif

    private var archived: Bool { result.session?.archived == true }

    // lead is a session's dot, and its room beside a draft.
    @ViewBuilder private var lead: some View {
        if let session = result.session { StatusDot(session: session) } else { Color.clear.frame(height: 0) }
    }

    private var title: Text { result.passage == nil ? marked(result.title) : Text(result.title) }

    private var excerpt: Text? {
        result.passage.map { marked(($0.user ? "You: " : "") + $0.excerpt) }
    }

    @Environment(\.self) private var environment

    private func marked(_ text: String) -> Text {
        var marks = AttributeContainer()
        marks.inlinePresentationIntent = .stronglyEmphasized
#if os(macOS)
        marks.foregroundColor = .primary
#else
        marks.foregroundColor = AdaptiveColor.searchMatch.resolve(in: environment)
#endif
        var marked = AttributedString(text)
        for place in places(of: words, in: text) {
            if let range = Range(place, in: marked) { marked[range].mergeAttributes(marks) }
        }
        return Text(marked)
    }
}

#if os(iOS)
// SearchPage is an iPhone's search, which takes the place of the session list
// until the user closes it.
struct SearchPage: View {
    let store: Store
    @State private var presented = true

    var body: some View {
        SearchResultsView(store: store)
            .searchable(
                text: Binding(get: { store.search?.text ?? "" }, set: { if store.search != nil { store.searchFor($0) } }),
                isPresented: $presented, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .onChange(of: presented) { if !presented { store.endSearch() } }
    }
}
#else
// SearchAction puts the user in the search field. Every instance does the same,
// so all are equal and a new one leaves dependents valid.
struct SearchAction: Equatable {
    let action: () -> Void

    func callAsFunction() { action() }

    static func == (_: Self, _: Self) -> Bool { true }
}

extension FocusedValues {
    @Entry var searchSessions: SearchAction?
}
#endif
