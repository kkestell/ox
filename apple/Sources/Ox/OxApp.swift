#if os(macOS)
import AppKit
import OxKit
import SwiftUI

@main
struct OxApp: App {
    @State private var store = Store(
        socket: Options.socketPath, retryDelay: .seconds(1), notifier: AppNotifier.shared, folder: Options.folder)
    @State private var addition = WorkspaceAddition()

    var body: some Scene {
        Window("Ox", id: "main") {
            MainWindow(store: store, addition: $addition)
        }
        .defaultSize(width: 1100, height: 720)
        .commands { OxCommands(store: store, addWorkspace: { addition = WorkspaceAddition(asking: true) }) }
        Settings { SettingsView(store: store) }
    }
}

// MainWindow is the window's content. It starts the store, reports to it
// whether the window is key, and gives the notifier the way to show the
// window when a notice is clicked.
private struct MainWindow: View {
    let store: Store
    @Binding var addition: WorkspaceAddition
    @Environment(\.openWindow) private var openWindow
    @Environment(\.controlActiveState) private var controlActiveState

    var body: some View {
        ContentView(store: store, addition: $addition)
            .onChange(of: controlActiveState, initial: true) { store.frontmost = controlActiveState == .key }
            .task {
                AppNotifier.shared.attach(store, showWindow: { openWindow(id: "main") })
                store.start()
            }
    }
}

// Options are the command-line flags: --socket dials oxd at that socket.
enum Options {
    // socketPath is the socket Ox.app dials: --socket's, or the default.
    static var socketPath: String {
        value(of: "--socket") ?? defaultSocketPath(environment: ProcessInfo.processInfo.environment)
    }

    // folder holds what the app keeps for the oxd it dials, beside its socket,
    // so each oxd has its own.
    static var folder: URL { URL(filePath: socketPath).deletingLastPathComponent().appending(path: "app") }

    private static func value(of flag: String) -> String? {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
}
#endif
