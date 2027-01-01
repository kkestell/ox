#if os(macOS)
import OxKit
import SwiftUI

// OxCommands are New Session, Add Workspace and Close in the File menu, Search
// Sessions in the Edit menu, the commands of tabs in the Window menu, and the
// Session menu: the actions of the selected session or new-session draft, each
// enabled by the rule its button uses in the store.
struct OxCommands: Commands {
    let store: Store
    let addWorkspace: () -> Void
    @FocusedValue(\.searchSessions) private var searchSessions

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Session") { store.openNewSession() }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(!store.canNewSession)
            Button("Add Workspace…", action: addWorkspace)
                .disabled(!store.canAddWorkspace)
        }
        // While the main window is key, ⌘W closes the file the active pane shows.
        CommandGroup(replacing: .saveItem) {
            if store.frontmost, let path = store.panes.activePane?.shown {
                Button("Close Tab") { store.arrange { $0.close(path) } }
                    .keyboardShortcut("w", modifiers: .command)
                closeWindow("Close Window", modifiers: [.command, .shift])
            } else {
                closeWindow("Close", modifiers: .command)
            }
        }
        CommandGroup(before: .windowList) {
            Group {
                Button("Show Previous Tab") { store.arrange { $0.showAdjacent(-1) } }
                    .keyboardShortcut(.tab, modifiers: [.control, .shift])
                Button("Show Next Tab") { store.arrange { $0.showAdjacent(1) } }
                    .keyboardShortcut(.tab, modifiers: .control)
            }
            .disabled(!store.frontmost || (store.panes.activePane?.tabs.count ?? 0) < 2)
            Divider()
        }
        CommandGroup(after: .textEditing) {
            Menu("Find") {
                FindButton("Find…", .start, store).keyboardShortcut("f", modifiers: .command)
                FindButton("Find Next", .next, store).keyboardShortcut("g", modifiers: .command)
                FindButton("Find Previous", .previous, store).keyboardShortcut("g", modifiers: [.command, .shift])
                FindButton("Use Selection for Find", .useSelection, store).keyboardShortcut("e", modifiers: .command)
                FindButton("Jump to Selection", .jumpToSelection, store).keyboardShortcut("j", modifiers: .command)
            }
            Button("Search Sessions") { searchSessions?() }
                .keyboardShortcut("k", modifiers: .command)
                .disabled(searchSessions == nil)
        }
        CommandMenu("Session") {
            let id = store.selection?.chat
            ActionButton("Send", on: id, can: { store.canSubmit($0, .send) }, act: { store.submit($0, .send) })
                .keyboardShortcut("d", modifiers: [.command, .shift])
            // A menu's key equivalent reaches the window before the prompt's
            // text view, so ⌘↩ and ⌘⇧↩ work while typing.
            ActionButton(queuePrompt, on: id, can: { store.canSubmit($0, .queue) }, act: { store.submit($0, .queue) })
                .keyboardShortcut(.return, modifiers: .command)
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

    private func closeWindow(_ title: String, modifiers: EventModifiers) -> some View {
        Button(title) { NSApp.keyWindow?.performClose(nil) }
            .keyboardShortcut("w", modifiers: modifiers)
    }
}

// FindButton finds in the chat or the file last used, while the main window is
// key.
private struct FindButton: View {
    let title: String
    let action: FileFind.Action
    let store: Store

    init(_ title: String, _ action: FileFind.Action, _ store: Store) {
        (self.title, self.action, self.store) = (title, action, store)
    }

    var body: some View {
        Button(title) { store.find(action) }.disabled(!store.frontmost || !store.canFind(action))
    }
}

// SettingPicker is one of a session's setting menus as a picker. Choosing
// another value configures the session.
private struct SettingPicker: View {
    let store: Store
    let session: String
    let menu: SettingMenu

    var body: some View {
        Picker(
            menu.title,
            selection: Binding(
                get: { menu.current },
                set: { if $0 != menu.current { store.configure(session, SettingChange(menu.field, $0)) } })
        ) {
            ForEach(menu.choices, id: \.value) { Text($0.name).tag($0.value) }
        }
        .disabled(!menu.enabled)
    }
}
#endif
