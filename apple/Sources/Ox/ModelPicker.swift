import OxKit
import SwiftUI

// ModelButton shows what a session or new-session draft runs on: its
// harness's icon, its model and its effort. It opens a picker of them, a
// popover on Mac and a sheet on iPhone.
struct ModelButton: View {
    let store: Store
    let session: String
    @State private var open = false

    var body: some View {
        if let picking = store.picking(session) {
            Button { open = true } label: {
                HStack(spacing: 5) {
                    HarnessIcon(harness: picking.harness.id)
                    Text(picking.modelName).fontWeight(.semibold).foregroundStyle(.primary)
                    if let effort = picking.effortName { Text(effort).foregroundStyle(.secondary) }
                    Image(systemName: "chevron.down").font(.caption2).foregroundStyle(.secondary)
                }
                .font(statusFont)
                .statusTarget()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("composer-model")
            .popover(isPresented: $open, arrowEdge: .top) {
                ModelPicker(store: store, session: session)
                    // Not in the status line's small type.
                    .environment(\.font, nil)
                    .environment(\.lineLimit, nil)
                    .foregroundStyle(.primary)
            }
        }
    }
}

// ModelPicker lists the models a session or draft can run on by the harness
// that offers them, under a search, with a slider for the efforts the current
// one takes. It stays open as the user picks.
private struct ModelPicker: View {
    let store: Store
    let session: String
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let picking = store.picking(session) {
            let groups = picking.groups.matching(search)
#if os(macOS)
            VStack(spacing: 0) {
                TextField("Search models", text: $search)
                    .textFieldStyle(.roundedBorder)
                    .padding([.horizontal, .top], 12)
                    .onSubmit { if let first = groups.lazy.compactMap(first).first { pick(first) } }
                List(selection: selection(picking)) {
                    ForEach(groups) { group in
                        section(group) { Text($0.name).tag(ModelChoice(harness: group.id, model: $0.id)) }
                    }
                }
                // The one style with neither lines between rows nor one under the
                // header at the top.
                .listStyle(.sidebar)
                .scrollContentBackground(.hidden)
                .overlay { if groups.isEmpty { ContentUnavailableView.search(text: search) } }
                EffortSlider(store: store, session: session, picking: picking)
            }
            .disabled(!picking.enabled)
            .frame(width: 300, height: 380)
#else
            NavigationStack {
                List {
                    ForEach(groups) { group in
                        section(group) { row($0, of: group, picking) }
                    }
                }
                .overlay { if groups.isEmpty { ContentUnavailableView.search(text: search) } }
                .safeAreaBar(edge: .bottom) { EffortSlider(store: store, session: session, picking: picking) }
                .disabled(!picking.enabled)
                .searchable(
                    text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search models")
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .navigationTitle("Model")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(role: .close) { dismiss() } }
                }
            }
            .presentationDetents([.medium, .large])
#endif
        }
    }

    private func section(_ group: ModelGroup, row: @escaping (Model) -> some View) -> some View {
        Section {
            if let note = group.note { Text(note).foregroundStyle(.secondary) }
            ForEach(group.models, id: \.id, content: row)
        } header: {
            // Not a Label, which would center the icon in a column of its own,
            // out of line with the models beneath.
            HStack(spacing: 6) {
                // The sidebar style would tint it.
                HarnessIcon(harness: group.id).foregroundStyle(Color.primary)
                Text(group.harness.name)
            }
        }
    }

    private func pick(_ choice: ModelChoice) {
        store.pickModel(session, harness: choice.harness, model: choice.model)
    }

#if os(macOS)
    private func first(of group: ModelGroup) -> ModelChoice? {
        group.models.first.map { ModelChoice(harness: group.id, model: $0.id) }
    }

    private func selection(_ picking: ModelPicking) -> Binding<ModelChoice?> {
        Binding(
            get: { picking.model.map { ModelChoice(harness: picking.harness.id, model: $0) } },
            set: { if let choice = $0 { pick(choice) } })
    }
#else
    private func row(_ model: Model, of group: ModelGroup, _ picking: ModelPicking) -> some View {
        let picked = group.id == picking.harness.id && model.id == picking.model
        return Button { pick(ModelChoice(harness: group.id, model: model.id)) } label: {
            HStack {
                Text(model.name).foregroundStyle(.primary)
                Spacer()
                if picked { Image(systemName: "checkmark").foregroundStyle(AdaptiveColor.accent) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
#endif
}

private struct ModelChoice: Hashable {
    let harness: String
    let model: String
}

// EffortSlider picks among the efforts the model takes, once the user lets
// go. A model with no choice of effort has none.
private struct EffortSlider: View {
    let store: Store
    let session: String
    let picking: ModelPicking
    // moved is where the user has moved the thumb without letting go.
    @State private var moved: Double?

    var body: some View {
        let efforts = picking.efforts
        if efforts.count > 1 {
            let picked = efforts.firstIndex { $0.value == picking.effort }
            let name = moved.map { efforts[Int($0)].name } ?? picking.effortName ?? ""
            VStack(spacing: 6) {
                HStack {
                    Text("Effort").foregroundStyle(.secondary)
                    Spacer()
                    Text(name)
                }
                Slider(
                    value: Binding(get: { moved ?? Double(picked ?? 0) }, set: { moved = $0 }),
                    in: 0...Double(efforts.count - 1), step: 1
                ) {
                    Text("Effort")
                } onEditingChanged: { editing in
                    guard !editing, let at = moved else { return }
                    store.pickEffort(session, efforts[Int(at)].value)
                    moved = nil
                }
                .labelsHidden()
                .accessibilityValue(name)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            // A drag on one model doesn't carry to another.
            .id(picking.model)
        }
    }
}

// ApprovalsMenu is a session's or draft's approval mode, as its icon, which
// opens a menu of the modes.
struct ApprovalsMenu: View {
    let store: Store
    let session: String

    var body: some View {
        if let menu = store.approvals(session), let mode = ApprovalMode(rawValue: menu.current) {
            Menu {
                Picker(
                    "Approvals",
                    selection: Binding(get: { mode }, set: { if $0 != mode { store.setApprovals(session, $0) } })
                ) {
                    ForEach(ApprovalMode.allCases, id: \.self) { Label($0.name, systemImage: $0.symbol).tag($0) }
                }
                .pickerStyle(.inline)
                .disabled(!menu.enabled)
            } label: {
                Image(systemName: mode.symbol)
                    .font(statusFont)
                    .foregroundStyle(.secondary)
                    .statusTarget()
            }
            .settingsMenuStyle()
            .accessibilityLabel("Approvals: \(mode.name)")
            .accessibilityIdentifier("composer-approvals")
            .help("""
                Approvals: \(mode.name). Manual asks before Ox’s tools change a file, or read, search, move, or \
                start a session outside this session’s current directory. YOLO never asks.
                """)
        }
    }
}

private extension ApprovalMode {
    var symbol: String {
        switch self {
        case .manual: "hand.raised"
        case .yolo: "bolt"
        }
    }
}

#if os(iOS)
private let statusFont = Font.subheadline
#else
private let statusFont = Font.callout
#endif

extension View {
    // statusTarget gives a button of the status line a finger's reach on
    // iPhone, without moving it or the composer.
    func statusTarget() -> some View {
#if os(iOS)
        frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
            .padding(.vertical, -13)
#else
        self
#endif
    }
}
