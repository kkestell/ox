import OxKit
import SwiftUI

// ContentView is the window: the sidebar and the detail, with the folder
// panel, the confirmation dialogs, the Rename prompt, and the alerts. Its views
// find the store in the environment as well.
struct ContentView: View {
    let store: Store
    @Binding var addition: WorkspaceAddition
#if os(macOS)
    @State private var columns = NavigationSplitViewVisibility.automatic
#else
    let computers: Computers
    let openSettings: () -> Void
    let addComputer: () -> Void
    @State private var preferredColumn = NavigationSplitViewColumn.sidebar
    @State private var workspacePath = ""
#endif

    var body: some View {
        navigation
            .environment(store)
            .environment(\.addWorkspace, AddWorkspaceAction { addWorkspace(for: $0) })
            .task { openLaunchSelection() }
#if os(macOS)
            .fileImporter(isPresented: $addition.asking, allowedContentTypes: [.folder]) { result in
                if case .success(let url) = result {
                    store.addWorkspace(path: url.path(percentEncoded: false), for: addition.draft)
                }
            }
#else
            .alert("Add Workspace", isPresented: $addition.asking) {
                TextField("Absolute path", text: $workspacePath)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Add") { store.addWorkspace(path: workspacePath, for: addition.draft) }
                    .disabled(!workspacePath.hasPrefix("/"))
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Enter the folder’s path on the computer running Ox.")
            }
            // A workspace added from the sidebar opens a draft in it.
            .onChange(of: store.shownNewSession?.id) { _, shown in
                if shown != nil { preferredColumn = .detail }
            }
#endif
            .confirmationDialog(
                removingTitle, isPresented: removingShown, titleVisibility: .visible, presenting: store.removing
            ) { _ in
                Button("Remove") { store.removeWorkspace() }
                Button("Cancel", role: .cancel) { store.dismissRemoval() }
            } message: { _ in
                Text("The folder stays on disk.")
            }
            .confirmationDialog(
                deletingTitle, isPresented: deletingShown, titleVisibility: .visible, presenting: store.deleting
            ) { _ in
                Button("Delete", role: .destructive) { store.delete() }
                Button("Cancel", role: .cancel) { store.dismissDeletion() }
            } message: { deletion in
                Text(deletedToo(deletion.children) + "You can’t undo this. Files in the workspace stay.")
            }
            .alert(renamingTitle, isPresented: renamingShown, presenting: store.renaming) { prompt in
                TextField(
                    renamesSession ? "Title" : "Name",
                    text: Binding(get: { store.renaming?.text ?? prompt.text }, set: { store.editRenaming($0) }))
                Button("Rename") { store.rename() }
                Button("Cancel", role: .cancel) { store.dismissRenaming() }
            } message: { prompt in
                switch prompt.target {
                case .workspace(_, let folder):
                    Text("Leave the name empty to use the folder name, “\(folder)”.")
                case .session:
                    Text("Ox and the agent won’t change a title you choose.")
                }
            }
            .alert(
                store.failure ?? "",
                isPresented: Binding(get: { store.failure != nil }, set: { if !$0 { store.dismissFailure() } })
            ) {
                Button("OK") {}
            }
    }

    @ViewBuilder private var navigation: some View {
#if os(macOS)
        NavigationSplitView(columnVisibility: $columns) {
            sidebar
        } detail: {
            DetailView(store: store)
        }
#else
        NavigationSplitView(preferredCompactColumn: $preferredColumn) {
            sidebar
                .toolbarTitleDisplayMode(.inline)
                // A search has the whole screen.
                .toolbar(store.search == nil ? .automatic : .hidden, for: .bottomBar)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button { store.searchFor("") } label: {
                            Label("Search", systemImage: "magnifyingglass")
                        }
                        Button(action: openSettings) {
                            Label("Settings", systemImage: "gearshape")
                        }
                        Button { addWorkspace() } label: {
                            Label("Add Workspace", systemImage: "folder.badge.plus")
                        }
                        .disabled(!store.canAddWorkspace)
                    }
                    ToolbarItem(placement: .bottomBar) {
                        ComputerMenu(computers: computers, add: addComputer)
                    }
                }
        } detail: {
            DetailView(store: store)
        }
#endif
    }

    private var sidebar: some View {
        sessionList
            // The least that fits the Mac's toolbar over it.
            .navigationSplitViewColumnWidth(min: 310, ideal: 310)
    }

    private var sessionList: some View {
#if os(macOS)
        SidebarView(
            store: store, addWorkspace: { addWorkspace() }, openNewSession: openNewSession,
            showSidebar: { if columns == .detailOnly { columns = .all } })
#else
        SidebarView(store: store, addWorkspace: { addWorkspace() }, openNewSession: openNewSession)
#endif
    }

    // addWorkspace opens the folder panel, or on iPhone the path prompt, for
    // the draft that asked for a workspace, if one did.
    private func addWorkspace(for draft: String? = nil) {
#if os(iOS)
        workspacePath = ""
#endif
        addition = WorkspaceAddition(asking: true, draft: draft)
    }

    private func openNewSession(_ workspace: String) {
        store.openNewSession(workspace: workspace)
#if os(iOS)
        preferredColumn = .detail
#endif
    }

    // openLaunchSelection selects the session the -select launch argument
    // names, so the window opens on its transcript.
    private func openLaunchSelection() {
        guard let id = UserDefaults.standard.string(forKey: "select") else { return }
        store.select(id)
#if os(iOS)
        preferredColumn = .detail
#endif
    }

    private var removingShown: Binding<Bool> {
        Binding(get: { store.removing != nil }, set: { if !$0 { store.dismissRemoval() } })
    }

    private var removingTitle: String { "Remove “\(store.removing?.displayName ?? "")”?" }

    private var deletingShown: Binding<Bool> {
        Binding(get: { store.deleting != nil }, set: { if !$0 { store.dismissDeletion() } })
    }

    private var deletingTitle: String { "Delete “\(store.deleting?.title ?? "")”?" }

    private func deletedToo(_ children: Int) -> String {
        switch children {
        case 0: ""
        case 1: "This also deletes its child session. "
        default: "This also deletes its \(children) child sessions. "
        }
    }

    private var renamesSession: Bool {
        if case .session = store.renaming?.target { true } else { false }
    }

    private var renamingTitle: String { renamesSession ? "Rename Session" : "Rename Workspace" }

    private var renamingShown: Binding<Bool> {
        Binding(get: { store.renaming != nil }, set: { if !$0 { store.dismissRenaming() } })
    }
}

// WorkspaceAddition is the folder panel or path prompt that adds a workspace:
// whether it is open, and the draft that asked for it, if one did.
struct WorkspaceAddition {
    var asking = false
    var draft: String?
}

// AddWorkspaceAction starts adding a workspace for a draft. Every instance
// sets the same window state, so all are equal and a new one leaves dependents
// valid.
struct AddWorkspaceAction: Equatable {
    let action: (String) -> Void

    func callAsFunction(for draft: String) { action(draft) }

    static func == (_: Self, _: Self) -> Bool { true }
}

extension EnvironmentValues {
    @Entry var addWorkspace = AddWorkspaceAction { _ in }
}
