import AppKit
import OxKit
import SwiftUI

// ComposerView is the box under the transcript: the prompt, the session's
// settings, and one button that is Send while the session is idle and Stop
// while it works. Return sends and Shift+Return starts a line; a Return that
// an input method takes to end a composition stays the input method's.
struct ComposerView: View {
    let store: Store
    let session: Session
    @FocusState private var focused: Bool

    private var chat: Chat { store.chat(session.id) }

    private var draft: Binding<String> {
        Binding(get: { chat.draft }, set: { store.setDraft(session.id, $0) })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = chat.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            VStack(spacing: 0) {
                let approvals = store.waiting(session.id)
                if !approvals.isEmpty {
                    PendingView(store: store, session: session.id, approvals: approvals)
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
            editor
            HStack(spacing: 8) {
                SettingsMenus(store: store, session: session)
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
                TextEditor(text: draft)
                    .scrollContentBackground(.hidden)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        guard press.modifiers.isEmpty, !composing else { return .ignored }
                        store.send(session.id)
                        return .handled
                    }
            }
            .onAppear { focused = true }
    }

    // composing is whether an input method holds marked text in the focused
    // editor, which SwiftUI does not expose.
    private var composing: Bool {
        (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() ?? false
    }

    // actionButton is Stop while the session works and the draft is blank, and
    // Send otherwise.
    @ViewBuilder private var actionButton: some View {
        let stopping = store.isWorking(session.id) && !chat.sendable
        Button {
            if stopping { store.interrupt(session.id) } else { store.send(session.id) }
        } label: {
            Image(systemName: stopping ? "stop.circle.fill" : "arrow.up.circle.fill")
                .font(.title)
        }
        .buttonStyle(.plain)
        .disabled(stopping ? !store.canStop(session.id) : !store.canSend(session.id))
    }
}

// SettingsMenus are the model, effort, and permission mode menus. A change in
// flight shows its requested value and a spinner. A model or effort the
// catalog no longer offers is added as an entry.
private struct SettingsMenus: View {
    let store: Store
    let session: Session

    var body: some View {
        if let settings = store.settings(session.id), let catalog = store.catalog {
            let models = catalog.harnesses[session.harness]?.models ?? []
            let efforts = models.first { $0.id == settings.model }?.efforts ?? []
            let pending = store.chat(session.id).pending?.field
            let enabled = store.canConfigure(session.id)
            menu(
                "Model", choices: models.map { Option(id: $0.id, name: $0.name) }, current: settings.model,
                pending: pending == "model"
            ) { store.configure(session.id, .model($0)) }
            .disabled(!enabled)
            menu(
                "Effort", choices: efforts, current: settings.effort,
                pending: pending == "effort"
            ) { store.configure(session.id, .effort($0)) }
            .disabled(!enabled || efforts.count < 2)
            menu(
                "Permission Mode", choices: catalog.permissionModes, current: settings.permissionMode,
                pending: pending == "permission_mode"
            ) { store.configure(session.id, .permissionMode($0)) }
            .disabled(!enabled)
        }
    }

    private func menu(
        _ title: String, choices: [Option], current: String, pending: Bool, change: @escaping (String) -> Void
    ) -> some View {
        let shown = current.isEmpty || choices.contains { $0.id == current }
            ? choices : choices + [Option(id: current, name: current)]
        return HStack(spacing: 4) {
            Picker(title, selection: Binding(get: { current }, set: { if $0 != current { change($0) } })) {
                ForEach(shown, id: \.id) { Text($0.name).tag($0.id) }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .fixedSize()
            if pending { ProgressView().controlSize(.mini) }
        }
    }
}
