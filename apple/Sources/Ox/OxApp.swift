#if os(macOS)
import AppKit
import OxKit
import SwiftUI

// dialRunningOxd dials the oxd already running at the socket Options names.
@MainActor private func dialRunningOxd() async throws -> Connection {
    try await dial(path: Options.socketPath)
}

@main
struct OxApp: App {
    @State private var store = Store(
        dial: dialRunningOxd, retryDelay: .seconds(1),
        notifier: AppNotifier.shared, drafts: DraftFolder(url: Options.draftsURL))
    // addingWorkspace is whether the folder panel for Add Workspace is open.
    @State private var addingWorkspace = false

    var body: some Scene {
        Window("Ox", id: "main") {
            MainWindow(store: store, addingWorkspace: $addingWorkspace)
        }
        .defaultSize(width: 1100, height: 720)
        .commands { OxCommands(store: store, addWorkspace: { addingWorkspace = true }) }
        Settings { SettingsView(store: store) }
    }
}

// MainWindow is the window's content. It starts the store, reports to it
// whether the window is key, and gives the notifier the way to show the
// window when a notice is clicked.
private struct MainWindow: View {
    let store: Store
    @Binding var addingWorkspace: Bool
    @Environment(\.openWindow) private var openWindow
    @Environment(\.controlActiveState) private var controlActiveState

    var body: some View {
        ContentView(store: store, addingWorkspace: $addingWorkspace)
            .onChange(of: controlActiveState, initial: true) { store.frontmost = controlActiveState == .key }
            .task {
                AppNotifier.shared.attach(store, showWindow: { openWindow(id: "main") })
                store.start()
            }
    }
}

// Options are the command-line flags: --socket dials oxd at that socket
// instead of the default. Ox.app never starts oxd; it dials the one running.
enum Options {
    static var socket: String? { value(of: "--socket") }

    // socketPath is the socket Ox.app dials: --socket's, or the default.
    static var socketPath: String {
        socket ?? defaultSocketPath(environment: ProcessInfo.processInfo.environment)
    }

    // draftsURL is the folder of the drafts for the oxd Ox.app dials: drafts
    // beside --socket's socket, or the default, so each oxd keeps its own.
    static var draftsURL: URL {
        if let socket { return URL(filePath: socket).deletingLastPathComponent().appending(path: "drafts") }
        return URL(filePath: defaultDraftsPath(environment: ProcessInfo.processInfo.environment))
    }

    private static func value(of flag: String) -> String? {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
}
#endif
