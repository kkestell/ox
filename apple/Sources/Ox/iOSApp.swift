#if os(iOS)
import AVFoundation
import OxKit
import SwiftUI
import VisionKit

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
        // Each Mac keeps its own drafts.
        let drafts = DraftFolder(url: URL.applicationSupportDirectory.appending(path: "drafts/\(endpoint.address)"))
        _store = State(
            initialValue: Store(host: endpoint.host, port: endpoint.port, retryDelay: .seconds(1), drafts: drafts))
        self.editConnection = editConnection
    }

    var body: some View {
        ContentView(store: store, addingWorkspace: $addingWorkspace, editConnection: editConnection)
            .onChange(of: scenePhase, initial: true) {
                store.frontmost = scenePhase == .active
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

private struct EndpointEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var host: String
    @State private var port: String
    @State private var scanning = false
    @State private var cameraDenied = false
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
                    Text("Scan the code in Ox Settings on your Mac, or enter its Tailscale address and iPhone port.")
                }
                if DataScannerViewController.isSupported {
                    Section {
                        Button("Scan Code", systemImage: "qrcode.viewfinder") { Task { await scan() } }
                    } footer: {
                        if cameraDenied { Text("Allow camera access for Ox in Settings to scan.") }
                    }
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
                        save(endpoint!)
                        dismiss()
                    }
                    .disabled(endpoint == nil)
                }
            }
        }
        .fullScreenCover(isPresented: $scanning) {
            CodeScanner { scanned in
                scanning = false
                save(scanned)
                dismiss()
            }
        }
    }

    // scan asks for camera access when it is undecided, then shows the
    // scanner, or says camera access is off.
    private func scan() async {
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        cameraDenied = !DataScannerViewController.isAvailable
        scanning = !cameraDenied
    }

    private var endpoint: MacEndpoint? { MacEndpoint(host: host, port: port) }
}
#endif
