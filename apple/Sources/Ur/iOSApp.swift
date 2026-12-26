#if os(iOS)
import AVFoundation
import UrKit
import os
import Security
import SwiftUI
import VisionKit

private let logger = Logger(subsystem: "com.kkestell.ur", category: "pairing")

@main
struct UrPhoneApp: App {
    @State private var pairing = SavedPairing.load()

    var body: some Scene {
        WindowGroup {
            Group {
                if let pairing {
                    ConnectedView(pairing: pairing, save: save)
                        .id(pairing)
                } else {
                    ContentUnavailableView {
                        Label("Connect to Mac", systemImage: "desktopcomputer")
                    } description: {
                        Text("Scan the code in Ur Settings on your Mac.")
                    } actions: {
                        if DataScannerViewController.isSupported {
                            ScanButton(found: save).buttonStyle(.borderedProminent)
                        }
                    }
                }
            }
        }
    }

    private func save(_ new: Pairing) {
        SavedPairing.save(new)
        pairing = new
    }
}

// SavedPairing is the pairing the iPhone keeps, in a Keychain item that stays
// on this device.
private enum SavedPairing {
    private static var item: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.kkestell.ur", kSecAttrAccount: "pairing"]
    }

    // load returns the saved pairing. In a simulator, which has no camera to
    // scan with, it is the pairing in the code the -pairing launch argument
    // gives.
    static func load() -> Pairing? {
        #if targetEnvironment(simulator)
        if let code = UserDefaults.standard.string(forKey: "pairing") { return Pairing(code: code) }
        #endif
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    static func save(_ pairing: Pairing) {
        guard let data = try? JSONEncoder().encode(pairing) else { return }
        var status = SecItemUpdate(item as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound {
            let added = item.merging([
                kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]) { $1 }
            status = SecItemAdd(added as CFDictionary, nil)
        }
        if status != errSecSuccess { logger.error("the pairing was not saved: Keychain error \(status)") }
    }
}

private struct ConnectedView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var store: Store
    @State private var addition = WorkspaceAddition()
    @State private var showingSettings = false
    let pairing: Pairing
    let save: (Pairing) -> Void

    init(pairing: Pairing, save: @escaping (Pairing) -> Void) {
        // Each paired Mac has its own drafts, wherever the iPhone reaches it.
        let folder = URL.applicationSupportDirectory.appending(path: "macs/\(pairing.id)")
        _store = State(initialValue: Store(pairing: pairing, retryDelay: .seconds(1), folder: folder))
        self.pairing = pairing
        self.save = save
    }

    var body: some View {
        ContentView(store: store, addition: $addition, openSettings: { showingSettings = true })
            .sheet(isPresented: $showingSettings) {
                PhoneSettings(store: store, pairing: pairing) { new in
                    showingSettings = false
                    save(new)
                }
            }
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

// PhoneSettings are the models to choose, and the connection to the Mac.
private struct PhoneSettings: View {
    @Environment(\.dismiss) private var dismiss
    let store: Store
    let pairing: Pairing
    // save keeps a changed pairing and closes the settings.
    let save: (Pairing) -> Void

    var body: some View {
        NavigationStack {
            Form {
                ForEach(Purpose.allCases, id: \.self) { purpose in
                    NavigationLink(purpose.title) {
                        ModelSettings(store: store, purpose: purpose)
                            .navigationTitle(purpose.title)
                            .navigationBarTitleDisplayMode(.inline)
                    }
                }
                NavigationLink("Connection") { ConnectionEditor(pairing: pairing, save: save) }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                }
            }
        }
        .loadsModelSettings(of: store)
    }
}

// ConnectionEditor changes where the iPhone reaches the Mac it is paired
// with, or pairs it again from a scanned code.
private struct ConnectionEditor: View {
    @State private var host: String
    @State private var port: String
    let pairing: Pairing
    let save: (Pairing) -> Void

    init(pairing: Pairing, save: @escaping (Pairing) -> Void) {
        _host = State(initialValue: pairing.host)
        _port = State(initialValue: String(pairing.port))
        self.pairing = pairing
        self.save = save
    }

    var body: some View {
        Form {
            Section {
                LabeledContent("Mac") {
                    TextField("Name or IP", text: $host)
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
                Text("The code gives the Mac's name on your local network. To connect over Tailscale, enter the Mac's Tailscale name or IP.")
            }
            if DataScannerViewController.isSupported {
                Section {
                    ScanButton(found: save)
                }
            }
        }
        .navigationTitle("Connection")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Connect") { save(moved!) }
                    .disabled(moved == nil)
            }
        }
    }

    // moved is the pairing at the entered host and port.
    private var moved: Pairing? { pairing.moved(host: host, port: port) }
}

// ScanButton scans the code in Ur.app's Settings and reports the pairing it
// holds. It asks for camera access when that is undecided, and says where to
// allow it when it is off.
private struct ScanButton: View {
    @Environment(\.openURL) private var openURL
    @State private var scanning = false
    @State private var cameraDenied = false
    let found: (Pairing) -> Void

    var body: some View {
        Button("Scan Code", systemImage: "qrcode.viewfinder") { Task { await scan() } }
            .fullScreenCover(isPresented: $scanning) {
                CodeScanner { scanned in
                    scanning = false
                    found(scanned)
                }
            }
            .alert("Camera Access Is Off", isPresented: $cameraDenied) {
                Button("Open Settings") { openURL(URL(string: UIApplication.openSettingsURLString)!) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Allow camera access for Ur in Settings to scan the code.")
            }
    }

    private func scan() async {
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        cameraDenied = !DataScannerViewController.isAvailable
        scanning = !cameraDenied
    }
}
#endif
