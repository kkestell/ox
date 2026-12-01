import OxKit
import SwiftUI

// ComposerView is the box under the transcript: the prompt and its attached
// images, the attach button, the settings row, and one button that is Send
// while the session is idle and Stop while it works.
struct ComposerView<Settings: View>: View {
    let store: Store
    let session: String
    @ViewBuilder let settings: Settings

    private var chat: Chat { store.chat(session) }

    private var draft: Binding<String> {
        Binding(get: { chat.draft }, set: { store.setDraft(session, $0) })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = chat.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            VStack(spacing: 0) {
                if let approval = store.front(session) {
                    PendingView(store: store, session: session, approval: approval)
                }
                box
            }
        }
        .frame(maxWidth: 800)
        .frame(maxWidth: .infinity)
        .padding(12)
        .background(.bar)
    }

    private var box: some View {
        VStack(spacing: 4) {
            if !chat.images.isEmpty {
                AttachmentsView(images: chat.images) { store.detach(session, $0) }
            }
            editor
            HStack(spacing: 8) {
                AttachButton { store.attach(session, $0) }
                settings
                Spacer()
                actionButton
            }
        }
        .padding(10)
        .background(.background, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(.separator))
    }

    // editor grows with its text from one line to eight. A hidden copy of the
    // text sets the height, and the editor fills it.
    private var editor: some View {
        Text(chat.draft.isEmpty ? " " : chat.draft)
            .lineLimit(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .hidden()
            .padding(.horizontal, 5)
            .overlay {
                PromptEditor(text: draft, submit: { store.send(session) }, attach: { store.attach(session, $0) })
            }
    }

    // actionButton is Stop while the session works and the draft is blank, and
    // Send otherwise.
    @ViewBuilder private var actionButton: some View {
        let stopping = store.isWorking(session) && !chat.sendable
        Button {
            if stopping { store.interrupt(session) } else { store.send(session) }
        } label: {
            Image(systemName: stopping ? "stop.circle.fill" : "arrow.up.circle.fill")
                .font(.title)
        }
        .buttonStyle(.plain)
        .disabled(stopping ? !store.canStop(session) : !store.canSend(session))
    }
}

// SettingsMenus are a session's model, effort, and permission mode menus. A
// change in flight shows its requested value and a spinner.
struct SettingsMenus: View {
    let store: Store
    let session: String

    var body: some View {
        ForEach(store.settingMenus(session), id: \.title) { menu in
            HStack(spacing: 4) {
                Picker(
                    menu.title,
                    selection: Binding(
                        get: { menu.current },
                        set: { if $0 != menu.current { store.configure(session, menu.field.patch($0)) } })
                ) {
                    ForEach(menu.choices, id: \.id) { Text($0.name).tag($0.id) }
                }
                .pickerStyle(.menu)
                .labelsHidden()
                .fixedSize()
                .disabled(!menu.enabled)
                if menu.pending { ProgressView().controlSize(.mini) }
            }
        }
    }
}

// NewSessionMenus are the new-session draft's settings: the model grouped by
// harness, the effort, the permission mode, and in a repository the worktree
// choice. Nothing changes while the creation is in flight.
struct NewSessionMenus: View {
    let store: Store
    let draft: NewSession
    let catalog: Catalog

    var body: some View {
        let form = draft.form
        let efforts = form.efforts(in: catalog)
        Group {
            Picker("Model", selection: model) {
                ForEach(catalog.harnesses.keys.sorted(), id: \.self) { harness in
                    Section(harness) {
                        ForEach(catalog.harnesses[harness]!.models, id: \.id) { model in
                            Text(model.name).tag(ModelChoice(harness: harness, model: model.id))
                        }
                    }
                }
            }
            Picker("Effort", selection: binding(\.effort)) {
                ForEach(efforts, id: \.id) { Text($0.name).tag($0.id) }
            }
            .disabled(efforts.count < 2)
            Picker("Permission Mode", selection: binding(\.permissionMode)) {
                ForEach(catalog.permissionModes, id: \.id) { Text($0.name).tag($0.id) }
            }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .fixedSize()
        .disabled(store.creatingNewSession)
        if draft.offersWorktree {
            Toggle("Worktree", isOn: binding(\.worktree))
                .fixedSize()
                .disabled(store.creatingNewSession)
        }
    }

    // binding edits one field of the draft's form through the store.
    private func binding<Value>(_ field: WritableKeyPath<NewSessionForm, Value>) -> Binding<Value> {
        Binding(
            get: { (store.newSession?.form ?? draft.form)[keyPath: field] },
            set: { value in
                guard var form = store.newSession?.form else { return }
                form[keyPath: field] = value
                store.editNewSession(form)
            })
    }

    // model is the Model menu's selection: a harness and one of its models.
    private var model: Binding<ModelChoice> {
        Binding(
            get: {
                let form = store.newSession?.form ?? draft.form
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
