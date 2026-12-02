import OxKit
import SwiftUI
#if os(iOS)
import UIKit
#endif

// ComposerView is the box under the transcript: the prompt and its attached
// images, the attach button, the settings row, and one button that is Send
// while the session is idle and Stop while it works.
struct ComposerView<Settings: View>: View {
    let store: Store
    let session: String
    // focusesOnAppear gives the prompt focus when the composer appears, as
    // for a new session's draft.
    var focusesOnAppear = false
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
            if chat.isLoadingImages {
                ProgressView("Loading images…")
                    .controlSize(.small)
            }
            VStack(spacing: 0) {
                if let approval = store.front(session) {
                    PendingView(store: store, session: session, approval: approval)
                }
                box
            }
            settingsRow
            .controlSize(.small)
            .padding(.horizontal, 4)
        }
        .frame(maxWidth: 800)
        .frame(maxWidth: .infinity)
        .padding(12)
        .background(.bar)
    }

    @ViewBuilder private var settingsRow: some View {
#if os(iOS)
        ScrollView(.horizontal) {
            HStack(spacing: 8) { settings }
        }
        .scrollIndicators(.hidden)
#else
        HStack(spacing: 8) { settings }
#endif
    }

    // box holds the attach button, the attached images over the prompt, and
    // the action button, with both buttons on the prompt's last line.
    private var box: some View {
        HStack(alignment: .bottom, spacing: 8) {
            AttachButton(beginAttachment: { store.beginAttachment(session) })
                .font(.title2)
                .foregroundStyle(.secondary)
                .frame(width: composerButtonHeight, height: composerButtonHeight)
            VStack(spacing: 4) {
                if !chat.images.isEmpty {
                    AttachmentsView(images: chat.images) { store.detach(session, $0) }
                        .padding(.top, 6)
                }
                editor
                    .padding(.vertical, 6)
            }
            actionButton
                .frame(width: composerButtonHeight, height: composerButtonHeight)
        }
        .padding(boxInset)
        .background(boxBackground, in: boxShape)
        .overlay(boxShape.strokeBorder(boxSeparator))
        .shadow(color: .black.opacity(0.15), radius: 1, y: 0.5)
    }

    // boxShape rounds a one-line box's ends fully, around the buttons.
    private var boxShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: composerButtonHeight / 2 + boxInset)
    }

    // editor grows with its text from one line to eight. A hidden copy of the
    // text sets the height, and the editor fills it.
    private var editor: some View {
        Text(chat.draft.isEmpty ? " " : chat.draft)
            .lineLimit(8)
#if os(iOS)
            .fixedSize(horizontal: false, vertical: true)
#endif
            .frame(maxWidth: .infinity, alignment: .leading)
            .hidden()
            .padding(.horizontal, 5)
            .overlay {
#if os(macOS)
                PromptEditor(text: draft, submit: { store.send(session) },
                             beginAttachment: { store.beginAttachment(session) }, focusesOnAppear: focusesOnAppear)
#else
                PromptEditor(text: draft, beginAttachment: { store.beginAttachment(session) })
#endif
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
        .accessibilityLabel(stopping ? "Stop" : "Send")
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

// composerButtonHeight is the height of the composer's buttons and of a
// one-line prompt, so the buttons line up with the prompt's last line.
private let composerButtonHeight: CGFloat = 28

// boxInset is the space between the composer's box and its buttons.
private let boxInset: CGFloat = 6

// boxBackground sets the composer's box apart from the bar around it: darker
// in dark mode, and the text background in light mode.
#if os(macOS)
private let boxBackground = Color(nsColor: NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        ? NSColor.black.withAlphaComponent(0.2) : .textBackgroundColor
})
private let boxSeparator = Color(nsColor: .separatorColor)
#else
private let boxBackground = Color(uiColor: .systemBackground)
private let boxSeparator = Color(uiColor: .separator)
#endif
