import OxKit
import SwiftUI

// NewSessionView is the new-session sheet: the workspace, the model grouped by
// harness, the effort, the permission mode, the worktree choice in a
// repository, and the first prompt with its images. Return creates. While
// the creation is in flight, nothing can change.
struct NewSessionView: View {
    let store: Store

    var body: some View {
        if let creation = store.newSession, let catalog = store.catalog {
            content(creation, catalog)
        }
    }

    private func content(_ creation: NewSession, _ catalog: Catalog) -> some View {
        let form = creation.form
        let efforts = form.efforts(in: catalog)
        return VStack(spacing: 0) {
            Form {
                Section {
                    Picker("Workspace", selection: binding(form, \.workspaceID)) {
                        ForEach(store.shownWorkspaces) { workspace in
                            Text((workspace.path as NSString).lastPathComponent).tag(workspace.id)
                        }
                    }
                    Picker("Model", selection: model(form, catalog)) {
                        ForEach(catalog.harnesses.keys.sorted(), id: \.self) { harness in
                            Section(harness) {
                                ForEach(catalog.harnesses[harness]!.models, id: \.id) { model in
                                    Text(model.name).tag(ModelChoice(harness: harness, model: model.id))
                                }
                            }
                        }
                    }
                    Picker("Effort", selection: binding(form, \.effort)) {
                        ForEach(efforts, id: \.id) { Text($0.name).tag($0.id) }
                    }
                    .disabled(efforts.count < 2)
                    Picker("Permission Mode", selection: binding(form, \.permissionMode)) {
                        ForEach(catalog.permissionModes, id: \.id) { Text($0.name).tag($0.id) }
                    }
                    if creation.offersWorktree {
                        Toggle("Worktree", isOn: binding(form, \.worktree))
                    }
                }
                Section {
                    PromptEditor(
                        text: binding(form, \.text), submit: { store.create() },
                        attach: { store.attachToNewSession($0) }
                    )
                    .frame(minHeight: 120)
                    HStack(alignment: .bottom, spacing: 8) {
                        AttachButton { store.attachToNewSession($0) }
                        if !form.images.isEmpty {
                            AttachmentsView(images: form.images) { store.detachFromNewSession($0) }
                        }
                    }
                }
            }
            .formStyle(.grouped)
            .disabled(creation.creating)
            .dropDestination(for: URL.self) { urls, _ in
                store.attachToNewSession(imageData(from: urls))
                return true
            }
            HStack {
                if let error = creation.error {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                        .lineLimit(3)
                }
                Spacer()
                if creation.creating { ProgressView().controlSize(.small) }
                Button("Cancel") { store.cancelNewSession() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(creation.creating)
                Button("Create") { store.create() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!store.canCreate)
            }
            .padding([.horizontal, .bottom], 20)
        }
        .frame(width: 520)
        .interactiveDismissDisabled(creation.creating)
    }

    // binding edits one field of the form through the store. It reads the
    // store's form, or the shown one once the sheet is closing.
    private func binding<Value>(_ shown: NewSessionForm, _ field: WritableKeyPath<NewSessionForm, Value>) -> Binding<Value> {
        Binding(
            get: { (store.newSession?.form ?? shown)[keyPath: field] },
            set: { value in
                guard var form = store.newSession?.form else { return }
                form[keyPath: field] = value
                store.editNewSession(form)
            })
    }

    // model is the Model pop-up's selection: a harness and one of its models.
    private func model(_ shown: NewSessionForm, _ catalog: Catalog) -> Binding<ModelChoice> {
        Binding(
            get: {
                let form = store.newSession?.form ?? shown
                return ModelChoice(harness: form.harness, model: form.model)
            },
            set: { choice in
                guard var form = store.newSession?.form else { return }
                form.choose(harness: choice.harness, model: choice.model, in: catalog)
                store.editNewSession(form)
            })
    }
}

private struct ModelChoice: Hashable {
    let harness: String
    let model: String
}
