#if os(macOS)
import OxKit
import SwiftUI

// SettingsView is the Settings window: the iPhone section shows the code Ox
// on iPhone scans to connect to this Mac. It asks oxd for the iPhone listener
// whenever the link comes up while it is open.
struct SettingsView: View {
    let store: Store

    var body: some View {
        Form {
            Section("iPhone") { iPhone }
        }
        .formStyle(.grouped)
        .frame(width: 420)
        .fixedSize(horizontal: false, vertical: true)
        .task(id: isUp) { store.loadIPhone() }
    }

    private var isUp: Bool {
        if case .up = store.link { true } else { false }
    }

    @ViewBuilder private var iPhone: some View {
        if !isUp {
            Note("Not connected to oxd.")
        } else {
            switch store.iphone {
            case nil:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            case .failed(let message):
                Note(verbatim: message)
            case .value(let listener):
                if listener.port == nil {
                    Note("iPhone connections are off.", "Set `iphone_port` in Ox's configuration, then restart oxd.")
                } else if let endpoint = listener.endpoint {
                    Pairing(endpoint: endpoint)
                } else {
                    Note(
                        "No Tailscale address.",
                        "oxd found no Tailscale address on this Mac when it started. Connect Tailscale, then restart oxd.")
                }
            }
        }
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

// Pairing is the code for an endpoint, its address as text, and how to scan
// it.
private struct Pairing: View {
    let endpoint: MacEndpoint

    var body: some View {
        if let code = qrCode(endpoint.address) {
            Image(decorative: code, scale: 1)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .frame(width: 200, height: 200)
                .frame(maxWidth: .infinity)
                .accessibilityElement()
                .accessibilityLabel("QR code for \(endpoint.address)")
        }
        LabeledContent("Address", value: endpoint.address)
            .textSelection(.enabled)
        Text("Scan this code from Connection in Ox on your iPhone.")
            .font(.callout)
            .foregroundStyle(.secondary)
    }
}
#endif
