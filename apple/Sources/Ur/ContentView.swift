import UrKit
import SwiftUI

// ContentView is the window: the sidebar and the detail, with the folder
// panel, the confirmation dialog, the Rename prompt, and the alerts. Its views
// find the store in the environment as well.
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
                // urd names where a session started by its path with symlinks resolved.
                if case .success(let url) = result,
                    let path = try? url.resourceValues(forKeys: [.canonicalPathKey]).canonicalPath
                {
                    store.addWorkspace(path: path)
                }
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
                Text("Enter the folder’s path on the Mac running Ur.")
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
            .alert("Rename Workspace", isPresented: renamingShown, presenting: store.renaming) { prompt in
                TextField(
                    "Name",
                    text: Binding(get: { store.renaming?.text ?? prompt.text }, set: { store.editRenaming($0) }))
                Button("Rename") { store.rename() }
                Button("Cancel", role: .cancel) { store.dismissRenaming() }
            } message: { prompt in
                Text("Leave the name empty to use the folder name, “\(prompt.folder)”.")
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

    private var removingShown: Binding<Bool> {
        Binding(get: { store.removing != nil }, set: { if !$0 { store.dismissRemoval() } })
    }

    private var removingTitle: String { "Remove “\(store.removing?.displayName ?? "")”?" }

    private var renamingShown: Binding<Bool> {
        Binding(get: { store.renaming != nil }, set: { if !$0 { store.dismissRenaming() } })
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
