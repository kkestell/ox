#if os(macOS)
import OxKit
import SwiftUI

// OxCommands are New Session and Add Workspace in the File menu, and the
// Session menu: the actions of the selected session, or of the new-session
// draft while it is shown, each enabled by the rule its button uses in the
// store.
struct OxCommands: Commands {
    let store: Store
    let addWorkspace: () -> Void

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Session…") { store.openNewSession() }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(!store.canNewSession)
            Button("Add Workspace…", action: addWorkspace)
                .disabled(!store.canAddWorkspace)
        }
        CommandMenu("Session") {
            let id = store.selection ?? store.shownNewSession?.sessionID
            Button("Send") { if let id { store.send(id) } }
                .keyboardShortcut("d", modifiers: [.command, .shift])
                .disabled(id.map { !store.canSend($0) } ?? true)
            Button("Stop") { if let id { store.interrupt(id) } }
                .keyboardShortcut(".", modifiers: .command)
                .disabled(id.map { !store.canStop($0) } ?? true)
            Divider()
            ForEach(id.map { store.settingMenus($0) } ?? [], id: \.title) { menu in
                Picker(
                    menu.title,
                    selection: Binding(
                        get: { menu.current },
                        set: { if let id, $0 != menu.current { store.configure(id, menu.field.patch($0)) } })
                ) {
                    ForEach(menu.choices, id: \.id) { Text($0.name).tag($0.id) }
                }
                .disabled(!menu.enabled)
            }
            Divider()
            let front = id.flatMap { id in store.front(id).map { (id, $0) } }
            Button("Allow") { if let (id, approval) = front { store.allow(id, approval) } }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(front.map { !store.canAllow($0.0, $0.1) } ?? true)
            Button("Deny") { if let (id, approval) = front { store.deny(id, approval) } }
                .keyboardShortcut("d", modifiers: .command)
                .disabled(front.map { !store.canDeny($0.0, $0.1) } ?? true)
            Divider()
            SessionActions(store: store, session: id)
            Divider()
            Button("Previous Session") { store.selectPrevious() }
                .keyboardShortcut("[", modifiers: [.command, .shift])
                .disabled(!store.canSelectPrevious)
            Button("Next Session") { store.selectNext() }
                .keyboardShortcut("]", modifiers: [.command, .shift])
                .disabled(!store.canSelectNext)
        }
        SidebarCommands()
    }
}
#endif
