#if os(iOS)
import AVFoundation
import OxKit
import os
import Security
import SwiftUI
import VisionKit

private let logger = Logger(subsystem: "com.kkestell.ox", category: "pairing")

@main
struct OxPhoneApp: App {
    // The folder has a Mac's name in it from when only those ran oxd, and
    // holds saved drafts.
    @State private var computers = Computers(
        keeper: Self.keeper, folder: .applicationSupportDirectory.appending(path: "macs"), defaults: .standard)

    var body: some Scene {
        WindowGroup { RootView(computers: computers) }
    }

    // A simulator has no camera to scan with, so there the pairings can come
    // from the codes the -pairing launch argument gives, one or more with
    // spaces between.
    private static var keeper: any PairingKeeper {
        #if targetEnvironment(simulator)
        if let codes = UserDefaults.standard.string(forKey: "pairing") { return LaunchPairings(codes: codes) }
        #endif
        return Keychain()
    }
}

// Keychain keeps each pairing in an item that stays on this device. Items are
// told apart by the pairing they hold: the account of one is only a unique
// string, and in the oldest it is not the pairing's ID.
private struct Keychain: PairingKeeper {
    private let service: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: "com.kkestell.ox",
    ]

    func load() -> [Pairing] { items().map(\.pairing) }

    func save(_ pairing: Pairing) {
        guard let data = try? JSONEncoder().encode(pairing) else { return }
        let status: OSStatus
        if let account = account(of: pairing.id) {
            status = SecItemUpdate(item(account) as CFDictionary, [kSecValueData: data] as CFDictionary)
        } else {
            let added = item(pairing.id).merging([
                kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]) { $1 }
            status = SecItemAdd(added as CFDictionary, nil)
        }
        if status != errSecSuccess { logger.error("the pairing was not saved: Keychain error \(status)") }
    }

    func remove(_ id: String) {
        guard let account = account(of: id) else { return }
        let status = SecItemDelete(item(account) as CFDictionary)
        if status != errSecSuccess { logger.error("the pairing was not removed: Keychain error \(status)") }
    }

    private func item(_ account: String) -> [CFString: Any] { service.merging([kSecAttrAccount: account]) { $1 } }

    private func account(of id: String) -> String? { items().first { $0.pairing.id == id }?.account }

    private func items() -> [(account: String, pairing: Pairing)] {
        var found: CFTypeRef?
        let query = service.merging([
            kSecMatchLimit: kSecMatchLimitAll, kSecReturnAttributes: true, kSecReturnData: true,
        ]) { $1 }
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        guard status == errSecSuccess, let items = found as? [[CFString: Any]] else {
            if status != errSecItemNotFound { logger.error("the pairings were not read: Keychain error \(status)") }
            return []
        }
        return items.compactMap { item in
            guard let account = item[kSecAttrAccount] as? String, let data = item[kSecValueData] as? Data,
                  let pairing = try? JSONDecoder().decode(Pairing.self, from: data)
            else { return nil }
            return (account, pairing)
        }
    }
}

#if targetEnvironment(simulator)
// LaunchPairings are the pairings a launch argument gives, for that launch.
private struct LaunchPairings: PairingKeeper {
    let codes: String

    func load() -> [Pairing] { codes.split(separator: " ").compactMap { Pairing(code: String($0)) } }
    func save(_: Pairing) {}
    func remove(_: String) {}
}
#endif

// RootView is the shown computer's sessions, or the way to pair with a first
// computer. It reports to computers how much of the app the user sees.
private struct RootView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var addition = WorkspaceAddition()
    @State private var showingSettings = false
    @State private var addingComputer = false
    let computers: Computers

    var body: some View {
        Group {
            if let computer = computers.shown {
                ContentView(
                    store: computer.store, addition: $addition, computers: computers,
                    openSettings: { showingSettings = true }, addComputer: { addingComputer = true }
                )
                // Another store is another window's worth of state.
                .id(ObjectIdentifier(computer.store))
                .sheet(isPresented: $showingSettings) {
                    PhoneSettings(computers: computers, computer: computer) { showingSettings = false }
                }
                .scansCode(when: $addingComputer) { computers.pair($0) }
            } else {
                ContentUnavailableView {
                    Label("Connect to a Computer", systemImage: "desktopcomputer")
                } description: {
                    Text("Scan the code in Ox Settings on your computer.")
                } actions: {
                    if DataScannerViewController.isSupported {
                        ScanButton { computers.pair($0) }.buttonStyle(.borderedProminent)
                    }
                }
            }
        }
        .onChange(of: scenePhase, initial: true) {
            switch scenePhase {
            case .active: computers.presence = .active
            case .inactive: computers.presence = .inactive
            case .background: computers.presence = .background
            @unknown default: break
            }
        }
    }
}

// ComputerMenu names the shown computer and says while it reconnects, switches
// to another, and adds one.
struct ComputerMenu: View {
    let computers: Computers
    let add: () -> Void

    var body: some View {
        Menu {
            Picker("Computer", selection: Binding(get: { computers.shown?.id ?? "" }, set: { computers.show($0) })) {
                ForEach(computers.all) { Text($0.pairing.label).tag($0.id) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
            if DataScannerViewController.isSupported {
                Button("Add Computer…", systemImage: "plus", action: add)
            }
        } label: {
            HStack(spacing: 6) {
                if let shown = computers.shown {
                    Image(systemName: "desktopcomputer")
                    VStack(alignment: .leading, spacing: 0) {
                        Text(shown.pairing.label).lineLimit(1)
                        if shown.store.reconnecting {
                            Text("Connecting…").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
        }
        .accessibilityIdentifier("computer")
    }
}

// PhoneSettings are the shown computer's: the models to choose, the key to
// search the web with, and the connection to it.
private struct PhoneSettings: View {
    let computers: Computers
    let computer: Computer
    let close: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section(computer.pairing.label) {
                    ForEach(Purpose.allCases, id: \.self) { purpose in
                        NavigationLink(purpose.title) {
                            ModelSettings(store: computer.store, purpose: purpose)
                                .navigationTitle(purpose.title)
                                .navigationBarTitleDisplayMode(.inline)
                        }
                    }
                    NavigationLink(SearchSettings.title) {
                        SearchSettings(store: computer.store)
                            .navigationTitle(SearchSettings.title)
                            .navigationBarTitleDisplayMode(.inline)
                    }
                    NavigationLink("Connection") {
                        ConnectionEditor(computers: computers, pairing: computer.pairing, close: close)
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close, action: close)
                }
            }
        }
        .loadsModelSettings(of: computer.store)
    }
}

// ConnectionEditor changes a computer's name and where the device reaches it,
// pairs with it again from a scanned code, or removes it. Each closes the
// settings.
private struct ConnectionEditor: View {
    @State private var name: String
    @State private var host: String
    @State private var port: String
    @State private var removing = false
    let computers: Computers
    let pairing: Pairing
    let close: () -> Void

    init(computers: Computers, pairing: Pairing, close: @escaping () -> Void) {
        _name = State(initialValue: pairing.name ?? "")
        _host = State(initialValue: pairing.host)
        _port = State(initialValue: String(pairing.port))
        self.computers = computers
        self.pairing = pairing
        self.close = close
    }

    var body: some View {
        Form {
            Section {
                LabeledContent("Name") {
                    TextField(pairing.named("").label, text: $name)
                        .autocorrectionDisabled()
                        .multilineTextAlignment(.trailing)
                }
                LabeledContent("Address") {
                    TextField("Host name or IP", text: $host)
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
                Text("The code gives the computer’s name on your local network. To connect over Tailscale, enter its Tailscale name or IP.")
            }
            if DataScannerViewController.isSupported {
                Section {
                    ScanButton { scanned in
                        close()
                        computers.pair(scanned, replacing: pairing.id)
                    }
                } footer: {
                    Text("Scan the new code if this computer unpaired its devices. To add another computer, tap this one’s name under the session list.")
                }
            }
            Section {
                Button("Remove Computer…", role: .destructive) { removing = true }
                    .confirmationDialog(
                        "Remove “\(pairing.label)”?", isPresented: $removing, titleVisibility: .visible
                    ) {
                        Button("Remove", role: .destructive) {
                            close()
                            computers.remove(pairing.id)
                        }
                    } message: {
                        Text("This deletes its unsent drafts from this device. Its sessions stay on the computer.")
                    }
            }
        }
        .navigationTitle("Connection")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    close()
                    computers.change(edited!)
                }
                .disabled(edited == nil)
            }
        }
    }

    // edited is the pairing with the entered name, host and port.
    private var edited: Pairing? { pairing.named(name).moved(host: host, port: port) }
}

// ScanButton scans the code in a computer's Ox Settings and reports the
// pairing it holds.
private struct ScanButton: View {
    @State private var asked = false
    let found: (Pairing) -> Void

    var body: some View {
        Button("Scan Code", systemImage: "qrcode.viewfinder") { asked = true }
            .scansCode(when: $asked, found: found)
    }
}

extension View {
    // scansCode scans a pairing code each time asked turns true, and turns it
    // back.
    fileprivate func scansCode(when asked: Binding<Bool>, found: @escaping (Pairing) -> Void) -> some View {
        modifier(CodeScanning(asked: asked, found: found))
    }
}

// CodeScanning asks for camera access when that is undecided, and says where
// to allow it when it is off.
private struct CodeScanning: ViewModifier {
    @Environment(\.openURL) private var openURL
    @State private var scanning = false
    @State private var cameraDenied = false
    @Binding var asked: Bool
    let found: (Pairing) -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: asked) {
                guard asked else { return }
                asked = false
                Task { await scan() }
            }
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
                Text("Allow camera access for Ox in Settings to scan the code.")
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
