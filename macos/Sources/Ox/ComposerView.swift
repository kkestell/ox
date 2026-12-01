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
                        guard press.modifiers.isEmpty, !inputMethodComposing() else { return .ignored }
                        store.send(session.id)
                        return .handled
                    }
            }
            .onAppear { focused = true }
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

// inputMethodComposing is whether an input method holds marked text in the
// focused editor, which SwiftUI does not expose. A Return that ends a
// composition belongs to the input method.
@MainActor
func inputMethodComposing() -> Bool {
    (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() ?? false
}

// SettingsMenus are the model, effort, and permission mode menus. A change in
// flight shows its requested value and a spinner.
private struct SettingsMenus: View {
    let store: Store
    let session: Session

    var body: some View {
        ForEach(store.settingMenus(session.id), id: \.title) { menu in
            HStack(spacing: 4) {
                Picker(
                    menu.title,
                    selection: Binding(
                        get: { menu.current },
                        set: { if $0 != menu.current { store.configure(session.id, menu.field.patch($0)) } })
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
