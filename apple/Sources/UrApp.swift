import AVFoundation
import SwiftUI

@main
struct UrApp: App {
    @State private var pairing = SavedPairing.load()
    @State private var scanning = false

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                Group {
                    if let pairing {
                        SessionsView(pairing: pairing).id(pairing)
                    } else {
                        NotPaired()
                    }
                }
                .navigationTitle("Ur")
                .toolbar {
                    Button("Scan Code", systemImage: "qrcode.viewfinder") {
                        Task {
                            // The scanner says so if the camera is off.
                            _ = await AVCaptureDevice.requestAccess(for: .video)
                            scanning = true
                        }
                    }
                }
            }
            .fullScreenCover(isPresented: $scanning) {
                CodeScanner { scanned in
                    SavedPairing.save(scanned)
                    pairing = scanned
                    scanning = false
                }
            }
        }
    }
}

private struct NotPaired: View {
    var body: some View {
        ContentUnavailableView(
            "Not Paired", systemImage: "qrcode",
            description: Text("Open Settings in Ur on your computer, choose Devices, and scan the code."))
    }
}

/// The sessions of the `urd` that `pairing` names, kept current while the app is open.
private struct SessionsView: View {
    private enum Link {
        case connecting
        case connected
        case failed(String)
        case unpaired
    }

    @Environment(\.scenePhase) private var scenePhase
    @State private var link = Link.connecting
    @State private var sessions: [Session] = []
    let pairing: Pairing

    var body: some View {
        Group {
            if case .unpaired = link {
                NotPaired()
            } else {
                List {
                    Section {
                        ForEach(sessions) { session in
                            LabeledContent(session.title.isEmpty ? session.name : session.title, value: session.state.name)
                        }
                    } header: {
                        switch link {
                        case .connected: Text(pairing.host)
                        case .failed(let reason): Text("Can’t reach \(pairing.host). \(reason)")
                        default: Text("Connecting to \(pairing.host)…")
                        }
                    }
                    .textCase(nil)
                }
            }
        }
        .task(id: scenePhase == .background) {
            if scenePhase != .background { await follow() }
        }
    }

    /// Watches the sessions, connecting again whenever the connection ends, until cancelled or this
    /// device is no longer paired.
    private func follow() async {
        while !Task.isCancelled {
            do {
                try await watchSessions(of: pairing) { current in
                    sessions = current
                    link = .connected
                }
            } catch is Unpaired {
                link = .unpaired
                return
            } catch {
                if Task.isCancelled { return }
                link = .failed(error.localizedDescription)
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }
}
