import AppKit
import OxKit
import SwiftUI

@main
struct OxApp: App {
    @State private var store = Store(
        dial: { try dial(path: Options.socket) }, retryDelay: .seconds(1), notifier: AppNotifier.shared)
    // addingWorkspace is whether the folder panel for Add Workspace is open.
    @State private var addingWorkspace = false

    var body: some Scene {
        Window("Ox", id: "main") {
            ContentView(store: store, addingWorkspace: $addingWorkspace)
                .task {
                    AppNotifier.shared.attach(store)
                    store.start()
                    if let id = Options.select { store.select(id) }
                    if let path = Options.snapshot {
                        await snapshot(store, to: path)
                    }
                }
        }
        .defaultSize(width: 1100, height: 720)
        .commands { OxCommands(store: store, addWorkspace: { addingWorkspace = true }) }
    }
}

// Options are the command-line flags: --socket chooses oxd's socket, --select
// selects a session, and --snapshot writes the window to a PNG and quits.
enum Options {
    static var socket: String {
        value(of: "--socket") ?? defaultSocketPath(environment: ProcessInfo.processInfo.environment)
    }

    static var select: String? { value(of: "--select") }
    static var snapshot: String? { value(of: "--snapshot") }

    private static func value(of flag: String) -> String? {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
}

// ContentView is the window: the sidebar and the detail, with the
// new-session sheet, the folder panel, the confirmation dialog, and the alert.
struct ContentView: View {
    let store: Store
    @Binding var addingWorkspace: Bool

    var body: some View {
        NavigationSplitView {
            SidebarView(store: store, addWorkspace: { addingWorkspace = true })
                .navigationSplitViewColumnWidth(min: 220, ideal: 280)
        } detail: {
            DetailView(store: store)
        }
        .toolbar {
            ToolbarItem {
                Button {
                    store.openNewSession()
                } label: {
                    Label("New Session", systemImage: "square.and.pencil")
                }
                .help("New Session")
                .disabled(!store.canNewSession)
            }
        }
        .sheet(
            isPresented: Binding(
                get: { store.newSession != nil },
                set: { if !$0 { store.cancelNewSession() } })
        ) {
            NewSessionView(store: store)
        }
        .fileImporter(isPresented: $addingWorkspace, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result { store.addWorkspace(path: url.standardizedFileURL.path) }
        }
        .confirmationDialog(
            confirmationTitle, isPresented: confirming, titleVisibility: .visible, presenting: store.confirmation
        ) { question in
            switch question {
            case .destroy:
                Button("Delete", role: .destructive) { store.confirm() }
            case .removeWorkspace:
                Button("Remove") { store.confirm() }
            }
            Button("Cancel", role: .cancel) { store.dismissConfirmation() }
        } message: { question in
            switch question {
            case .destroy: Text("You can’t undo this action.")
            case .removeWorkspace: Text("The folder stays on disk.")
            }
        }
        .alert(
            store.failure ?? "",
            isPresented: Binding(get: { store.failure != nil }, set: { if !$0 { store.dismissFailure() } })
        ) {
            Button("OK") {}
        }
    }

    private var confirming: Binding<Bool> {
        Binding(get: { store.confirmation != nil }, set: { if !$0 { store.dismissConfirmation() } })
    }

    private var confirmationTitle: String {
        switch store.confirmation {
        case .destroy(let id):
            "Delete “\(store.listing?.sessions[id]?.label ?? id)”?"
        case .removeWorkspace(let id):
            "Remove “\(store.listing?.workspaces.first { $0.id == id }.map { ($0.path as NSString).lastPathComponent } ?? id)”?"
        case nil:
            ""
        }
    }
}
