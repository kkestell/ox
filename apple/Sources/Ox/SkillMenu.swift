import OxKit
import SwiftUI

// SkillMenu lists the skills a slash in the composer completes to. It grows
// to about visibleRows rows and then scrolls, keeping the highlight in view.
struct SkillMenu: View {
    let skills: [Skill]
    let highlighted: Int
    let choose: (Skill) -> Void
    @ScaledMetric private var maxHeight = defaultRowHeight * CGFloat(visibleRows)

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(skills.enumerated()), id: \.element.name) { index, skill in
                        Button { choose(skill) } label: { row(skill, highlighted: index == highlighted) }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(index == highlighted ? .isSelected : [])
                            .id(skill.name)
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(skills.count > visibleRows ? .automatic : .hidden)
            .frame(maxHeight: maxHeight)
            .fixedSize(horizontal: false, vertical: true)
            .onChange(of: highlighted) { proxy.scrollTo(skills[highlighted].name) }
        }
    }

    private func row(_ skill: Skill, highlighted: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(skill.slashCommand)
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

private let visibleRows = 6
#if os(macOS)
private let defaultRowHeight: CGFloat = 40
#else
private let defaultRowHeight: CGFloat = 50
#endif
