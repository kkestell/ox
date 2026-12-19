#if os(macOS)
import OxKit
import SwiftUI

// OxCommands are New Session, Add Workspace, and Close in the File menu, the
// tab commands in the Window menu, and the Session menu: the actions of the selected session or new-session draft,
// each enabled by the rule its button uses in the store.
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
        // While the main window is key, ⌘W closes the file the active group
        // shows; with the chat shown, or another window key, it closes the
        // window.
        CommandGroup(replacing: .saveItem) {
            let tab = store.frontmost ? store.panes.activeTab : nil
            if case .file(let path) = tab {
                Button("Close Tab") { store.closeFile(path) }
                    .keyboardShortcut("w", modifiers: .command)
                Button("Close Window") { NSApp.keyWindow?.performClose(nil) }
                    .keyboardShortcut("w", modifiers: [.command, .shift])
            } else {
                Button("Close") { NSApp.keyWindow?.performClose(nil) }
                    .keyboardShortcut("w", modifiers: .command)
            }
        }
        CommandGroup(before: .windowList) {
            let single = !store.frontmost || store.panes.groups.first { $0.id == store.panes.active }!.tabs.count < 2
            Button("Show Previous Tab") { store.panes.selectAdjacent(-1) }
                .keyboardShortcut(.tab, modifiers: [.control, .shift])
                .disabled(single)
            Button("Show Next Tab") { store.panes.selectAdjacent(1) }
                .keyboardShortcut(.tab, modifiers: .control)
                .disabled(single)
            Divider()
        }
        CommandMenu("Session") {
            let id = store.selection?.id
            ActionButton("Send", on: id, can: { store.canSubmit($0, .send) }, act: { store.submit($0, .send) })
                .keyboardShortcut("d", modifiers: [.command, .shift])
            // A menu's key equivalent reaches the window before the prompt's
            // text view, so ⌘⇧↩ works while typing.
            ActionButton(
                "Stop and Send", on: id, can: { store.canSubmit($0, .stopAndSend) },
                act: { store.submit($0, .stopAndSend) }
            )
            .keyboardShortcut(.return, modifiers: [.command, .shift])
            ActionButton("Stop", on: id, can: store.canStop, act: store.interrupt)
                .keyboardShortcut(".", modifiers: .command)
            Divider()
            if let id {
                ForEach(store.settingMenus(id), id: \.title) { SettingPicker(store: store, session: id, menu: $0) }
            }
            Divider()
            let front = id.flatMap { id in store.front(id).map { (id, $0) } }
            ActionButton("Allow", on: front, can: { store.canAllow($0.0, $0.1) }, act: { store.allow($0.0, $0.1) })
                .keyboardShortcut(.return, modifiers: .command)
            ActionButton("Deny", on: front, can: { store.canAnswer($0.0, $0.1) }, act: { store.deny($0.0, $0.1) })
                .keyboardShortcut("d", modifiers: .command)
            Divider()
            if case .newSession(let draft) = store.selection {
                DraftActions(store: store, draft: draft)
            } else {
                SessionActions(store: store, session: id)
            }
            Divider()
            let neighbors = store.sidebarNeighbors
            Button("Previous Session") { store.selectPrevious() }
                .keyboardShortcut("[", modifiers: [.command, .shift])
                .disabled(neighbors.previous == nil)
            Button("Next Session") { store.selectNext() }
                .keyboardShortcut("]", modifiers: [.command, .shift])
                .disabled(neighbors.next == nil)
        }
        SidebarCommands()
    }
}
#endif
