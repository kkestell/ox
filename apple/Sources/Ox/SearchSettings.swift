import OxKit
import SwiftUI

// SearchSettings saves, replaces and removes the key agents search the web
// with. It asks oxd whether there is one whenever the link comes up while it
// is open.
struct SearchSettings: View {
    static let title = "Web Search"

    let store: Store
    @State private var key = ""

    var body: some View {
        let state = store.searchKey
        let ready = store.link.isUp && state.saved != nil && !state.saving
        Form {
            Section {
                SecureField("Brave Search key", text: $key, prompt: Text(state.saved == true ? "New key" : "Key"))
                    .onSubmit { if ready { save() } }
                Button(state.saving ? "Saving…" : "Save", action: save).disabled(!ready || isBlank)
                if let error = state.error { Text(error).foregroundStyle(AdaptiveColor.error) }
            } header: {
                Text("Agents search the web with your Brave Search key. [Get a key from Brave](https://api-dashboard.search.brave.com). Ox checks it with one search before saving it.")
                    .font(.callout)
                    .fontWeight(.regular)
                    .textCase(nil)
            }
            if let saved = state.saved {
                Section {
                    Text(saved ? "A key is saved." : "No key is saved, so agents can’t search the web.")
                    if saved {
                        Button("Remove Key", role: .destructive) { store.removeSearchKey() }.disabled(!ready)
                    }
                }
            }
        }
        .formStyle(.grouped)
        .task(id: store.link.isUp) { store.loadSearchKey() }
        .onChange(of: state.saving) {
            if !state.saving, store.searchKey.error == nil { key = "" }
        }
    }

    private var isBlank: Bool { key.trimmingCharacters(in: .whitespaces).isEmpty }

    private func save() { if !isBlank { store.saveSearchKey(key) } }
}
