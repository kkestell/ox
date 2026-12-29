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
// one takes. It stays open as the user picks. On Mac the keyboard stays in the
// search, where the arrows highlight a model and Return picks it.
private struct ModelPicker: View {
    let store: Store
    let session: String
    @State private var search = ""
#if os(macOS)
    // moved is the model the arrows or a click last moved to.
    @State private var moved: ModelChoice?
    @FocusState private var searching: Bool
#else
    @Environment(\.dismiss) private var dismiss
#endif

    var body: some View {
        if let picking = store.picking(session) {
            let groups = picking.groups.matching(search)
#if os(macOS)
            let highlighted = highlighted
            VStack(spacing: 0) {
                TextField("Search models", text: $search)
                    .textFieldStyle(.roundedBorder)
                    .padding([.horizontal, .top], 12)
                    .focused($searching)
                    .onAppear { searching = true }
                    .onChange(of: search) { moved = nil }
                    .onKeyPress(.downArrow) { move(1) }
                    .onKeyPress(.upArrow) { move(-1) }
                    // The field can call this as of the render before the last,
                    // so it reads what is highlighted now.
                    .onSubmit { if let choice = self.highlighted { pick(choice) } }
                ScrollViewReader { list in
                    List {
                        ForEach(groups) { group in
                            section(group) { model in
                                let choice = ModelChoice(harness: group.id, model: model.id)
                                row(model, choice, picked: choice == picking.choice, highlighted: choice == highlighted)
                                    .id(choice)
                            }
                        }
                    }
                    // The one style with neither lines between rows nor one under the
                    // header at the top.
                    .listStyle(.sidebar)
                    .scrollContentBackground(.hidden)
                    .overlay { if groups.isEmpty { ContentUnavailableView.search(text: search) } }
                    .onChange(of: highlighted, initial: true) {
                        // An optional ID matches no row's.
                        if let highlighted { list.scrollTo(highlighted) }
                    }
                }
                EffortSlider(store: store, session: session, picking: picking)
            }
            .disabled(!picking.enabled)
            .frame(width: 300, height: 380)
#else
            NavigationStack {
                List {
                    ForEach(groups) { group in
                        section(group) { model in
                            let choice = ModelChoice(harness: group.id, model: model.id)
                            Button { pick(choice) } label: { row(model, picked: choice == picking.choice) }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(choice == picking.choice ? .isSelected : [])
                        }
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

    private func section(_ group: ModelGroup, @ViewBuilder row: @escaping (Model) -> some View) -> some View {
        Section {
            if let note = group.note { Text(note).foregroundStyle(.secondary) }
            ForEach(group.models, id: \.id, content: row)
        } header: {
            // Not a Label, which would center the icon in a column of its own,
            // out of line with the models beneath.
#if os(macOS)
            HStack(spacing: 5) {
                HarnessIcon(harness: group.id)
                Text(group.harness.name)
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
            // Off the first model's highlight.
            .padding(.bottom, 4)
#else
            HStack(spacing: 6) {
                HarnessIcon(harness: group.id).foregroundStyle(Color.primary)
                Text(group.harness.name)
            }
#endif
        }
    }

    private func pick(_ choice: ModelChoice) {
        store.pickModel(session, harness: choice.harness, model: choice.model)
    }

#if os(macOS)
    // choices are the models that match the search, in order.
    private var choices: [ModelChoice] {
        (store.picking(session)?.groups.matching(search) ?? []).flatMap { group in
            group.models.map { ModelChoice(harness: group.id, model: $0.id) }
        }
    }

    // highlighted is the model Return picks: the one the arrows moved to, the
    // current one before a search, or the first.
    private var highlighted: ModelChoice? {
        let choices = choices
        if let moved, choices.contains(moved) { return moved }
        if search.isEmpty, let current = store.picking(session)?.choice, choices.contains(current) { return current }
        return choices.first
    }

    // move steps the highlight through the models, around from either end.
    private func move(_ step: Int) -> KeyPress.Result {
        let choices = choices
        guard let highlighted, let index = choices.firstIndex(of: highlighted) else { return .ignored }
        moved = choices[(index + step + choices.count) % choices.count]
        return .handled
    }

    // The row draws its own highlight, as a list without focus would draw its
    // selection gray.
    private func row(_ model: Model, _ choice: ModelChoice, picked: Bool, highlighted: Bool) -> some View {
        Button {
            moved = choice
            pick(choice)
        } label: {
            HStack {
                Text(model.name)
                Spacer()
                if picked { Image(systemName: "checkmark") }
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(highlighted ? Color.white : .primary)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .listRowBackground(
            RoundedRectangle(cornerRadius: 6)
                .fill(AdaptiveColor.accent)
                .opacity(highlighted ? 1 : 0)
                .padding(.horizontal, 10))
        .background(RefusesFirstResponder())
    }
#else
    private func row(_ model: Model, picked: Bool) -> some View {
        HStack {
            Text(model.name).foregroundStyle(.primary)
            Spacer()
            if picked { Image(systemName: "checkmark").foregroundStyle(AdaptiveColor.accent) }
        }
        .contentShape(Rectangle())
    }
#endif
}

private struct ModelChoice: Hashable {
    let harness: String
    let model: String
}

private extension ModelPicking {
    var choice: ModelChoice? { model.map { ModelChoice(harness: harness.id, model: $0) } }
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
