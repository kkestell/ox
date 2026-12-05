import OxKit
import SwiftUI

// SkillMenu lists the skills a slash in the composer completes to: each as
// its command with its argument hint, over its description. It grows to
// about visibleRows rows and then scrolls, keeping the highlighted row in
// view.
// Choosing a row hands its skill to choose.
//
// The menu stays in the view tree while closed, at zero height, so its glass
// is never inserted or removed. Opening and closing animate its height with
// the rows pinned to its top edge and clipped at its bottom: as the menu's
// top edge rises from the box below, the rows rise with it. Its scroll view
// leaves the tree once the menu has closed, because on iPhone a scroll view
// left there stops the action button's long-press menu from running its
// action.
struct SkillMenu: View {
    let skills: [Skill]
    let highlighted: Int
    let choose: (Skill) -> Void
    // maxHeight is about visibleRows rows' height, which follows the text
    // size.
    @ScaledMetric private var maxHeight = defaultRowHeight * CGFloat(visibleRows)
    // shown is the menu as it last stood open, which it keeps showing while
    // it closes, and empty once it has closed.
    @State private var shown = Shown()

    private struct Shown: Equatable {
        var skills: [Skill] = []
        var highlighted = 0
    }

    private var isOpen: Bool { !skills.isEmpty }

    var body: some View {
        let current = isOpen ? Shown(skills: skills, highlighted: highlighted) : shown
        Group {
            if !current.skills.isEmpty {
                ScrollViewReader { proxy in
                    // The scroll view takes its rows' height up to maxHeight.
                    // While its height animates, the rows briefly overflow
                    // it, so it shows a scroller only when the rows
                    // outnumber what fits.
                    ScrollView { rows(current) }
                        .scrollBounceBehavior(.basedOnSize)
                        .scrollIndicators(current.skills.count > visibleRows ? .automatic : .hidden)
                        .frame(maxHeight: maxHeight)
                        .fixedSize(horizontal: false, vertical: true)
                        .onChange(of: highlighted) {
                            guard skills.indices.contains(highlighted) else { return }
                            proxy.scrollTo(skills[highlighted].name)
                        }
                }
            }
        }
        // The box's own padding is the inset below the last row.
        .padding([.horizontal, .top], 6)
        .frame(height: isOpen ? nil : 0, alignment: .top)
        .clipped()
        .opacity(isOpen ? 1 : 0)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: menuCornerRadius))
        .allowsHitTesting(isOpen)
        .accessibilityHidden(!isOpen)
        .onChange(of: current) { if isOpen { shown = current } }
        .transaction(value: isOpen) { transaction in
            guard !isOpen else { return }
            transaction.addAnimationCompletion { shown = Shown() }
        }
    }

    private func rows(_ menu: Shown) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(menu.skills.enumerated()), id: \.element.name) { index, skill in
                Button { choose(skill) } label: { row(skill, highlighted: index == menu.highlighted) }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(index == menu.highlighted ? .isSelected : [])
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

// visibleRows is how many rows the menu shows before it scrolls.
private let visibleRows = 6

// defaultRowHeight is a row with a description at the default text size, and
// menuCornerRadius shapes the menu, at each platform's scale.
#if os(macOS)
private let defaultRowHeight: CGFloat = 40
private let menuCornerRadius: CGFloat = 14
#else
private let defaultRowHeight: CGFloat = 50
private let menuCornerRadius: CGFloat = 20
#endif
