import UrKit
import SwiftUI

extension Purpose {
    var title: String {
        switch self {
        case .sessions: "Models"
        case .children: "Child Sessions"
        }
    }

    fileprivate var explanation: String {
        switch self {
        case .sessions:
            "Turn on the models and efforts to pick from for your sessions. With none on, you pick from them all."
        case .children:
            "An agent can always start a child session on its own model and effort. Turn on any others it may choose."
        }
    }
}

extension View {
    // loadsModelSettings reads what ModelSettings shows whenever this appears
    // or the link comes up, and has pickers and drafts follow once it goes.
    func loadsModelSettings(of store: Store) -> some View {
        // Each harness is asked for its models, so they must be known.
        task(id: store.link.isUp && !store.harnesses.isEmpty) { store.openModelSettings() }
            .onDisappear { store.closeModelSettings() }
    }
}

// ModelSettings chooses the models and efforts for a purpose, by the harness
// that offers them. Each change saves at once.
struct ModelSettings: View {
    let store: Store
    let purpose: Purpose
    @State private var filter = ""

    var body: some View {
        let chosen = store.chosenModels[purpose] ?? ChosenModels()
        Form {
            Section {
#if os(macOS)
                TextField("Filter models", text: $filter, prompt: Text("Filter models")).labelsHidden()
#endif
                if let error = chosen.error { Text(error).foregroundStyle(AdaptiveColor.error) }
            } header: {
                Text(purpose.explanation)
                    .font(.callout)
                    .fontWeight(.regular)
                    .textCase(nil)
            }
            ForEach(store.harnesses, id: \.id) { harness in
                section(harness, chosen)
            }
        }
        .formStyle(.grouped)
#if os(iOS)
        .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: "Filter models")
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
#endif
    }

    private func section(_ harness: HarnessInfo, _ chosen: ChosenModels) -> some View {
        let offer = store.offer(harness.id)
        let rows = chosen.rows(harness.id, offer: offer, matching: filter)
        return Section {
            switch offer {
            case .failed(let message)?: Text(message).foregroundStyle(AdaptiveColor.error)
            case .asking?: Text("Loading models…").foregroundStyle(.secondary)
            case .offered?, nil: if rows.isEmpty { Text("No models match.").foregroundStyle(.secondary) }
            }
            ForEach(rows) { row in
                Toggle(isOn: Binding(
                    get: { chosen.has(row.model) }, set: { _ in store.toggleModel(purpose, row.model) })
                ) {
                    Text(row.model.name)
                    Text(row.gone ? "\(row.model.id) · no longer offered" : row.model.id)
                }
                if chosen.has(row.model), !row.model.efforts.isEmpty { efforts(row.model, chosen) }
            }
        } header: {
            Label { Text(harness.name) } icon: { HarnessIcon(harness: harness.id) }
        }
        .disabled(!chosen.known)
    }

    // efforts are the efforts the model takes, any of which the user can
    // choose.
    @ViewBuilder private func efforts(_ model: HarnessModel, _ chosen: ChosenModels) -> some View {
#if os(macOS)
        HStack(spacing: 12) {
            ForEach(model.efforts, id: \.value) { effort in
                Toggle(effort.name, isOn: Binding(
                    get: { chosen.has(effort, of: model) },
                    set: { _ in store.toggleEffort(purpose, model, effort) }))
            }
        }
        .toggleStyle(.checkbox)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Efforts of \(model.name)")
#else
        ForEach(model.efforts, id: \.value) { effort in
            let on = chosen.has(effort, of: model)
            Button { store.toggleEffort(purpose, model, effort) } label: {
                HStack {
                    Text(effort.name).foregroundStyle(.primary)
                    Spacer()
                    if on { Image(systemName: "checkmark").foregroundStyle(AdaptiveColor.accent) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, 16)
            .accessibilityAddTraits(on ? .isSelected : [])
        }
#endif
    }
}
