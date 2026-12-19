import OxKit
import SwiftUI

// ContentView is the window: the sidebar and the detail, with the folder
// panel, the confirmation dialog, the Rename prompt, and the alerts. Its views find the store in
// the environment as well.
struct ContentView: View {
    let store: Store
    @Binding var addingWorkspace: Bool
#if !os(macOS)
    let editConnection: () -> Void
    @State private var preferredColumn = NavigationSplitViewColumn.sidebar
    @State private var workspacePath = ""
#endif

    var body: some View {
        navigation
            .environment(store)
            .environment(\.addWorkspace, AddWorkspaceAction(action: addWorkspace))
            .task { openLaunchSelection() }
#if os(macOS)
            .fileImporter(isPresented: $addingWorkspace, allowedContentTypes: [.folder]) { result in
                if case .success(let url) = result { store.addWorkspace(path: url.standardizedFileURL.path) }
            }
#else
            .alert("Add Workspace", isPresented: $addingWorkspace) {
                TextField("Absolute path on Mac", text: $workspacePath)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Add") { store.addWorkspace(path: workspacePath) }
                    .disabled(!workspacePath.hasPrefix("/"))
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Enter the folder’s path on the Mac running Ox.")
            }
#endif
            .confirmationDialog(
                confirmationTitle, isPresented: confirming, titleVisibility: .visible, presenting: store.confirmation
            ) { question in
                switch question {
                case .destroy:
                    Button("Delete", role: .destructive) { store.confirm() }
                case .removeWorkspace:
                    Button("Remove") { store.confirm() }
                case .archive:
                    Button("Archive", role: .destructive) { store.confirm() }
                }
                Button("Cancel", role: .cancel) { store.dismissConfirmation() }
            } message: { question in
                switch question {
                case .destroy: Text("You can’t undo this action.")
                case .removeWorkspace: Text("The folder stays on disk.")
                case .archive(_, let reason):
                    Text("The \(reason). Archiving deletes the worktree and this work. You can’t undo this action.")
                }
            }
            .alert(renamingTitle, isPresented: renamingShown, presenting: store.renaming) { prompt in
                TextField(
                    renamingField,
                    text: Binding(get: { store.renaming?.text ?? prompt.text }, set: { store.editRenaming($0) }))
                Button("Rename") { store.rename() }
                    .disabled(store.renaming?.canRename != true)
                Button("Cancel", role: .cancel) { store.dismissRenaming() }
            } message: { prompt in
                if case .workspace(_, let folder) = prompt.target {
                    Text("Leave the name empty to use the folder name, “\(folder)”.")
                }
            }
            .alert(
                store.failure ?? "",
                isPresented: Binding(get: { store.failure != nil }, set: { if !$0 { store.dismissFailure() } })
            ) {
                Button("OK") {}
            }
            // Dismissing one warning leaves the binding true while more wait,
            // so the alert presents the next.
            .alert(
                "Session Archived — Worktree Cleanup Incomplete",
                isPresented: Binding(
                    get: { !store.archiveWarnings.isEmpty }, set: { if !$0 { store.dismissArchiveWarning() } }),
                presenting: store.archiveWarnings.first
            ) { _ in
                Button("OK") {}
            } message: { warning in
                Text(warning)
            }
    }

    @ViewBuilder private var navigation: some View {
#if os(macOS)
        NavigationSplitView {
            sidebar
        } detail: {
            DetailView(store: store)
        }
        .toolbar { ToolbarItem { newSession } }
#else
        NavigationSplitView(preferredCompactColumn: $preferredColumn) {
            sidebar
                .toolbarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button(action: editConnection) {
                            Label("Connection", systemImage: "gearshape")
                        }
                        newSession
                    }
                }
        } detail: {
            DetailView(store: store)
        }
#endif
    }

    private var sidebar: some View {
        SidebarView(
            store: store,
            addWorkspace: addWorkspace,
            openNewSession: openNewSession
        )
        .navigationSplitViewColumnWidth(min: 220, ideal: 280)
    }

    // addWorkspace opens the folder panel, or on iPhone the path prompt.
    private func addWorkspace() {
#if os(iOS)
        workspacePath = ""
#endif
        addingWorkspace = true
    }

    private var newSession: some View {
        Button {
            openNewSession(nil)
        } label: {
            Label("New Session", systemImage: "square.and.pencil")
        }
        .help("New Session")
        .disabled(!store.canNewSession)
    }

    private func openNewSession(_ workspace: String?) {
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

    private var confirming: Binding<Bool> {
        Binding(get: { store.confirmation != nil }, set: { if !$0 { store.dismissConfirmation() } })
    }

    private var renamingShown: Binding<Bool> {
        Binding(get: { store.renaming != nil }, set: { if !$0 { store.dismissRenaming() } })
    }

    private var renamingTitle: String {
        if case .workspace = store.renaming?.target { "Rename Workspace" } else { "Rename Session" }
    }

    private var renamingField: String {
        if case .workspace = store.renaming?.target { "Name" } else { "Title" }
    }

    private var confirmationTitle: String {
        switch store.confirmation {
        case .destroy(let id):
            "Delete “\(store.listing?.sessions[id]?.label ?? id)”?"
        case .removeWorkspace(let id):
            "Remove “\(store.listing?.workspaces.first { $0.id == id }.map(\.displayName) ?? id)”?"
        case .archive(let id, _):
            "Archive “\(store.listing?.sessions[id]?.label ?? id)” anyway?"
        case nil:
            ""
        }
    }
}

// AddWorkspaceAction starts adding a workspace. Every instance sets the same
// window state, so all are equal and a new one leaves dependents valid.
struct AddWorkspaceAction: Equatable {
    let action: () -> Void

    func callAsFunction() { action() }

    static func == (_: Self, _: Self) -> Bool { true }
}

extension EnvironmentValues {
    @Entry var addWorkspace = AddWorkspaceAction {}
}
