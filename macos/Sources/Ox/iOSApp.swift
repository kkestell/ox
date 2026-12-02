#if os(iOS)
import Network
import OxKit
import SwiftUI

@main
struct OxPhoneApp: App {
    @AppStorage("macEndpoint") private var savedEndpoint = ""
    @State private var editingEndpoint = false

    var body: some Scene {
        WindowGroup {
            let endpoint = MacEndpoint(savedEndpoint)
            Group {
                if let endpoint {
                    ConnectedView(endpoint: endpoint) { editingEndpoint = true }
                        .id(endpoint)
                } else {
                    ContentUnavailableView {
                        Label("Connect to Mac", systemImage: "desktopcomputer")
                    } description: {
                        Text("Connect to the Mac running Ox on your Tailscale network.")
                    } actions: {
                        Button("Set Up Connection") { editingEndpoint = true }
                            .buttonStyle(.borderedProminent)
                    }
                }
            }
            .sheet(isPresented: $editingEndpoint) {
                EndpointEditor(endpoint: endpoint) { savedEndpoint = $0.address }
            }
        }
    }
}

private struct ConnectedView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var store: Store
    @State private var addingWorkspace = false
    let editConnection: () -> Void

    init(endpoint: MacEndpoint, editConnection: @escaping () -> Void) {
        _store = State(initialValue: Store(host: endpoint.host, port: endpoint.port, retryDelay: .seconds(1)))
        self.editConnection = editConnection
    }

    var body: some View {
        ContentView(store: store, addingWorkspace: $addingWorkspace, editConnection: editConnection)
            .onChange(of: scenePhase, initial: true) {
                switch scenePhase {
                case .active: store.start()
                case .background: store.suspend()
                case .inactive: break
                @unknown default: break
                }
            }
            .onDisappear { store.suspend() }
    }
}

private struct MacEndpoint: Hashable {
    let host: String
    let port: UInt16

    init?(host enteredHost: String, port enteredPort: String) {
        let host = enteredHost.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = enteredPort.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = host.hasSuffix(".") ? host.dropLast() : host[...]
        guard !name.isEmpty, let number = UInt16(port), number > 0 else { return nil }
        guard IPv6Address(host) != nil || name.split(separator: ".", omittingEmptySubsequences: false).allSatisfy({
            !$0.isEmpty && $0.first != "-" && $0.last != "-" && $0.utf8.allSatisfy {
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
            }
        }) else { return nil }
        self.host = host.lowercased()
        self.port = number
    }

    init?(_ address: String) {
        guard let split = address.lastIndex(of: ":") else { return nil }
        self.init(host: String(address[..<split]), port: String(address[address.index(after: split)...]))
    }

    var address: String { "\(host):\(port)" }
}

private struct EndpointEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var host: String
    @State private var port: String
    let save: (MacEndpoint) -> Void

    init(endpoint: MacEndpoint?, save: @escaping (MacEndpoint) -> Void) {
        _host = State(initialValue: endpoint?.host ?? "")
        _port = State(initialValue: endpoint.map { String($0.port) } ?? "")
        self.save = save
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Mac") {
                        TextField("Tailscale name or IP", text: $host)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Port") {
                        TextField("Port", text: $port)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                    }
                } footer: {
                    Text("Use the port your Mac shares through Tailscale Serve.")
                }
            }
            .navigationTitle("Connection")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") {
                        guard let endpoint else { return }
                        save(endpoint)
                        dismiss()
                    }
                    .disabled(endpoint == nil)
                }
            }
        }
    }

    private var endpoint: MacEndpoint? { MacEndpoint(host: host, port: port) }
}
#endif
