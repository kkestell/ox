#if os(macOS)
import UrKit
import SwiftUI

// SettingsView is the Settings window: a tab for the models of each purpose,
// and one that shows the code Ur on iPhone scans to pair with this Mac and
// unpairs every iPhone. It asks urd for what it shows whenever the link comes
// up while it is open.
struct SettingsView: View {
    let store: Store

    var body: some View {
        TabView {
            Tab(Purpose.sessions.title, systemImage: "cpu") { models(.sessions) }
            Tab(Purpose.children.title, systemImage: "arrow.turn.down.right") { models(.children) }
            Tab("iPhone", systemImage: "iphone") {
                Form { iPhone }
                    .settingsTab()
                    .task(id: isUp) { store.loadPairing() }
            }
        }
        .loadsModelSettings(of: store)
    }

    private func models(_ purpose: Purpose) -> some View {
        ModelSettings(store: store, purpose: purpose).frame(width: 480, height: 520)
    }

    private var isUp: Bool { store.link.isUp }

    // iPhone is the code, or a note while urd is not connected or has refused,
    // or a spinner until it replies.
    @ViewBuilder private var iPhone: some View {
        if !isUp {
            Note("Not connected to urd.")
        } else {
            switch store.pairing {
            case nil:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            case .failed(let message):
                Note(verbatim: message)
            case .value(let pairing):
                if let code = pairing.code {
                    PairingCode(code: code, address: pairing.address ?? "") { store.unpairDevices() }
                } else {
                    Note(
                        "iPhone connections are off.",
                        "urd listens for them once it runs with `--remote-port`, as `make install` sets up.")
                }
            }
        }
    }
}

extension View {
    // settingsTab gives a tab's form the window's fixed width and its fitted
    // height.
    fileprivate func settingsTab() -> some View {
        formStyle(.grouped)
            .frame(width: 420)
            .fixedSize(horizontal: false, vertical: true)
    }
}

// Note is a headline over its secondary explanation.
private struct Note: View {
    let headline: Text
    let detail: Text?

    init(_ headline: LocalizedStringKey, _ detail: LocalizedStringKey? = nil) {
        self.headline = Text(headline)
        self.detail = detail.map { Text($0) }
    }

    init(verbatim headline: String) {
        self.headline = Text(verbatim: headline)
        detail = nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            headline
            if let detail { detail.foregroundStyle(.secondary).font(.callout) }
        }
    }
}

// PairingCode is the code that pairs an iPhone with this Mac, the address it
// sends the iPhone to, how to scan it, and the button that replaces it.
private struct PairingCode: View {
    let code: String
    let address: String
    let unpair: () -> Void
    @State private var confirming = false

    var body: some View {
        if let image = qrCode(code) {
            Image(decorative: image, scale: 1)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .frame(width: 200, height: 200)
                .frame(maxWidth: .infinity)
                .accessibilityElement()
                .accessibilityLabel("QR code for \(address)")
        }
        LabeledContent("Address", value: address)
            .textSelection(.enabled)
        Text("Scan this code with Ur on your iPhone. Anyone who scans it can use Ur on this Mac.")
            .font(.callout)
            .foregroundStyle(.secondary)
        Button("Unpair All iPhones…", role: .destructive) { confirming = true }
            .confirmationDialog("Unpair all iPhones?", isPresented: $confirming) {
                Button("Unpair", role: .destructive, action: unpair)
            } message: {
                Text("Every iPhone is disconnected and stays out until it scans the new code.")
            }
    }
}
#endif
