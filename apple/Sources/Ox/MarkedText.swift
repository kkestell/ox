import OxKit
import SwiftUI

// MarkedText is a text in parts, one under another, with what the marks of its
// environment find in it highlighted.
struct MarkedText: View {
    let parts: [AttributedString]
    @Environment(\.marks) private var marks

    var body: some View {
        let marked = parts.marked(marks)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(marked.indices, id: \.self) { i in
                let part = marked[i]
                if let current = part.current {
                    part.text(tagging: current).tellingPlace()
                } else {
                    Text(part.text)
                }
            }
        }
    }
}

extension EnvironmentValues {
    // marks are what the texts highlight, of a search or a find.
    @Entry var marks = Marks.none
}

// MarkedPart is a part of a text with its highlights, and where the match that
// the user is at begins in it, if it does.
private struct MarkedPart {
    var text: AttributedString
    var current: Range<AttributedString.Index>?

    // text(tagging) is the text with the match tagged, for its layout to tell.
    func text(tagging match: Range<AttributedString.Index>) -> Text {
        let (before, after) = (text[..<match.lowerBound], text[match.upperBound...])
        return Text("\(Text(AttributedString(before)))\(Text(AttributedString(text[match])).customAttribute(CurrentMatch()))\(Text(AttributedString(after)))")
    }
}

private struct CurrentMatch: TextAttribute {}

private extension [AttributedString] {
    // marked is each part with its highlights. What is found can begin in one
    // part and end in the next.
    func marked(_ marks: Marks) -> [MarkedPart] {
        var marked = map { MarkedPart(text: $0) }
        guard marks != .none else { return marked }
        let texts = map { String($0.characters) }
        var start = 0
        let found = marks.marks(in: texts.joined(separator: "\n"))
        for (i, text) in texts.enumerated() {
            let whole = NSRange(location: start, length: text.utf16.count)
            for (range, mark) in found {
                guard let shared = range.intersection(whole), shared.length > 0,
                    let place = Range(NSRange(location: shared.location - start, length: shared.length), in: self[i])
                else { continue }
                marked[i].text[place].mergeAttributes(mark.look)
                if mark == .current, shared.location == range.location { marked[i].current = place }
            }
            start += whole.length + 1
        }
        return marked
    }
}

private extension Marks.Mark {
    var look: AttributeContainer {
        var look = AttributeContainer()
        let yellow = Color(red: 1, green: 214 / 255, blue: 10 / 255)
        switch self {
        case .found, .current:
            look.backgroundColor = yellow
            look.foregroundColor = .black
        case .match:
            look.backgroundColor = yellow.opacity(0.3)
        }
        return look
    }
}

// CurrentPlace is where the match that the user is at shows.
private struct CurrentPlace: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

private extension Text {
    // tellingPlace has the text tell where its tagged match is.
    func tellingPlace() -> some View {
        overlayPreferenceValue(Text.LayoutKey.self) { layouts in
            GeometryReader { proxy in
                if let place = layouts.lazy.compactMap({ $0.place(in: proxy) }).first {
                    Color.clear
                        .frame(width: place.width, height: place.height)
                        .anchorPreference(key: CurrentPlace.self, value: .bounds) { $0 }
                        .offset(x: place.minX, y: place.minY)
                }
            }
            .allowsHitTesting(false)
        }
    }
}

private extension Text.LayoutKey.AnchoredLayout {
    // place is where the tagged match begins.
    func place(in proxy: GeometryProxy) -> CGRect? {
        let run = layout.lazy.flatMap { $0 }.first { $0[CurrentMatch.self] != nil }
        guard let run else { return nil }
        let origin = proxy[origin]
        return run.typographicBounds.rect.offsetBy(dx: origin.x, dy: origin.y)
    }
}

extension View {
    // onCurrentMatch tells where in the view the match that the user is at
    // shows, as that changes, and nil while it doesn't.
    func onCurrentMatch(_ act: @escaping (CGRect?) -> Void) -> some View {
        backgroundPreferenceValue(CurrentPlace.self) { place in
            GeometryReader { proxy in
                Color.clear.onChange(of: place.map { proxy[$0] }, initial: true) { act($1) }
            }
        }
    }
}

// SidewaysScrollView scrolls sideways, and to the match that the user is at.
struct SidewaysScrollView<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var position = ScrollPosition()
    @State private var shown = CGRect.zero

    var body: some View {
        ScrollView(.horizontal) {
            content.onCurrentMatch { place in
                guard let place, place.minX < shown.minX || place.maxX > shown.maxX else { return }
                position.scrollTo(x: max(0, place.midX - shown.width / 2))
            }
        }
        .scrollPosition($position)
        .onScrollGeometryChange(for: CGRect.self, of: \.visibleRect) { shown = $1 }
    }
}
