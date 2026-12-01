import AppKit
import OxKit
import SwiftUI

@main
struct OxApp: App {
    @State private var store = Store(
        dial: { try dial(path: Options.socket) }, retryDelay: .seconds(1), notifier: AppNotifier.shared)

    var body: some Scene {
        Window("Ox", id: "main") {
            ContentView(store: store)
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
        .commands { OxCommands(store: store) }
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

struct ContentView: View {
    let store: Store

    var body: some View {
        NavigationSplitView {
            SidebarView(store: store)
                .navigationSplitViewColumnWidth(min: 220, ideal: 280)
        } detail: {
            DetailView(store: store)
        }
    }
}
