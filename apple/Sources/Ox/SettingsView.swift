#if os(macOS)
import OxKit
import SwiftUI

// SettingsView is the Settings window. Its iPhone tab shows the code Ox on
// iPhone scans to pair with this Mac and unpairs every iPhone, and its
// OpenRouter tab saves or removes the OpenRouter API key Ur uses. Each tab
// asks oxd for what it shows whenever the link comes up while it is open.
struct SettingsView: View {
    let store: Store

    var body: some View {
        TabView {
            Tab("iPhone", systemImage: "iphone") {
                Form { iPhone }
                    .settingsTab()
                    .task(id: isUp) { store.loadIPhone() }
            }
            Tab("OpenRouter", systemImage: "key") {
                OpenRouterTab(store: store, isUp: isUp)
                    .settingsTab()
                    .task(id: isUp) { store.loadOpenRouterKey() }
            }
        }
    }

    private var isUp: Bool { store.link.isUp }

    private var iPhone: some View {
        Reply(isUp: isUp, loaded: store.iphone) { pairing in
            if let code = pairing.code {
                PairingCode(code: code, address: pairing.address ?? "") { store.unpairIPhones() }
            } else {
                Note("iPhone connections are off.", "Set `iphone_port` in Ox's configuration, then restart oxd.")
            }
        }
    }
}

// Reply is what a tab shows of oxd's reply: a note while oxd is not
// connected or has refused, a spinner until the reply arrives, and then its
// value.
private struct Reply<Value: Sendable & Equatable, Content: View>: View {
    let isUp: Bool
    let loaded: Loaded<Value>?
    @ViewBuilder let content: (Value) -> Content

    var body: some View {
        if !isUp {
            Note("Not connected to oxd.")
        } else {
            switch loaded {
            case nil:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            case .failed(let message):
                Note(verbatim: message)
            case .value(let value):
                content(value)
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

// OpenRouterTab saves or removes oxd's OpenRouter API key. A saved key is
// never shown again. The typed key stays in the field after a refused save,
// and is cleared once the key is stored.
private struct OpenRouterTab: View {
    let store: Store
    let isUp: Bool
    @State private var key = ""

    var body: some View {
        Form {
            Reply(isUp: isUp, loaded: store.openRouterKey) { state in
                row(state)
                if let error = store.openRouterError {
                    Text(verbatim: error).font(.callout).foregroundStyle(.secondary)
                }
            }
        }
        .onChange(of: store.openRouterKey) { _, new in
            if new == .value(.present) { key = "" }
        }
    }

    @ViewBuilder private func row(_ state: OpenRouterKey) -> some View {
        switch state {
        case .absent, .removing:
            HStack {
                SecureField("API Key", text: $key, prompt: Text(verbatim: "sk-or-v1-…"))
                    .onSubmit(save)
                if state == .removing {
                    spinner
                } else {
                    Button("Save", action: save).disabled(!canSave).accessibilityLabel("Save")
                }
            }
        case .present, .saving:
            LabeledContent("API Key") {
                HStack {
                    Text(verbatim: "••••••••••••").foregroundStyle(.secondary)
                    if state == .saving {
                        spinner
                    } else {
                        Button("Remove") { store.removeOpenRouterKey() }.disabled(store.openRouterBusy)
                            .accessibilityLabel("Remove")
                    }
                }
            }
        }
    }

    private var spinner: some View {
        ProgressView().controlSize(.small)
    }

    private var trimmed: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canSave: Bool { !trimmed.isEmpty && !store.openRouterBusy }

    private func save() {
        guard canSave else { return }
        store.saveOpenRouterKey(trimmed)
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
        Text("Scan this code with Ox on your iPhone. Anyone who scans it can use Ox on this Mac.")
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
