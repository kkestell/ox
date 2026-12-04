import OxKit
import SwiftUI

// SkillMenu lists the skills a slash in the composer completes to: each as
// its command with its argument hint, over its description. It grows to
// about six rows and then scrolls, keeping the highlighted row in view.
// Choosing a row hands its skill to choose.
struct SkillMenu: View {
    let skills: [Skill]
    let highlighted: Int
    let choose: (Skill) -> Void
    // maxHeight is about six rows' height, which follows the text size.
    @ScaledMetric private var maxHeight = defaultRowHeight * 6
    // shown is whether the menu has appeared. The scroll view is an AppKit
    // view, which draws its first frame before the glass's insertion
    // animation masks it, so the rows stay hidden until the menu appears.
    @State private var shown = false

    var body: some View {
        ScrollViewReader { proxy in
            // The scroll view takes its rows' height up to maxHeight.
            ScrollView { rows }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: maxHeight)
                .fixedSize(horizontal: false, vertical: true)
                .onChange(of: highlighted) {
                    guard skills.indices.contains(highlighted) else { return }
                    proxy.scrollTo(skills[highlighted].name)
                }
        }
        .opacity(shown ? 1 : 0)
        .onAppear { withAnimation(.smooth) { shown = true } }
        .padding(6)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: menuCornerRadius))
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(skills.enumerated()), id: \.element.name) { index, skill in
                Button { choose(skill) } label: { row(skill, highlighted: index == highlighted) }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(index == highlighted ? .isSelected : [])
                    .accessibilityIdentifier("skill-\(skill.name)")
                    .id(skill.name)
            }
        }
    }

    private func row(_ skill: Skill, highlighted: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text("/ox:\(skill.name)")
                    .font(.body.monospaced().weight(.semibold))
                if !skill.argumentHint.isEmpty {
                    Text(skill.argumentHint)
                        .foregroundStyle(.secondary)
                }
            }
            .lineLimit(1)
            if !skill.description.isEmpty {
                Text(skill.description)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(
            highlighted ? AnyShapeStyle(.tint.opacity(0.2)) : AnyShapeStyle(.clear),
            in: RoundedRectangle(cornerRadius: 8))
        .contentShape(Rectangle())
    }
}

// defaultRowHeight is a row with a description at the default text size, and
// menuCornerRadius shapes the menu, at each platform's scale.
#if os(macOS)
private let defaultRowHeight: CGFloat = 40
private let menuCornerRadius: CGFloat = 14
#else
private let defaultRowHeight: CGFloat = 50
private let menuCornerRadius: CGFloat = 20
#endif
