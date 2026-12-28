#if os(macOS)
import OxKit
import SwiftUI

// McpSettings lists the user's MCP servers, turns them on and off, and opens
// the form that adds or edits one. It asks oxd for them whenever the link
// comes up while it is open.
struct McpSettings: View {
    static let title = "MCP Servers"

    let store: Store
    @State private var editing: Editing?

    // Editing is what the form is for: one of the servers, or a new one.
    private struct Editing: Identifiable {
        let server: McpServer?
        var id: String { server?.name ?? "" }
    }

    var body: some View {
        let state = store.mcpServers
        Form {
            Section {
                if let error = state.error { Text(error).foregroundStyle(AdaptiveColor.error) }
                if let servers = state.saved {
                    if servers.isEmpty { Text("No servers yet.").foregroundStyle(.secondary) }
                    ForEach(servers) { row($0, busy: !store.link.isUp || state.changing) }
                }
            } header: {
                Text("Agents get the tools of each server that is on, and every tool takes up some of the model’s context. Servers run on the computer running Ox. A change reaches an idle session with your next prompt.")
                    .font(.callout)
                    .fontWeight(.regular)
                    .textCase(nil)
            } footer: {
                Button("Add Server…") { editing = Editing(server: nil) }.disabled(state.saved == nil)
            }
        }
        .formStyle(.grouped)
        .task(id: store.link.isUp) { store.loadMcpServers() }
        .sheet(item: $editing) { McpServerEditor(store: store, server: $0.server) }
    }

    private func row(_ server: McpServer, busy: Bool) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(server.name)
                Text(([server.command] + server.args).joined(separator: " "))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer()
            Button("Edit…") { editing = Editing(server: server) }.accessibilityLabel("Edit \(server.name)")
            Toggle(server.name, isOn: Binding(get: { server.on }, set: { store.switchMcpServer(server.name, on: $0) }))
                .labelsHidden()
                .disabled(busy)
        }
    }
}

// McpServerEditor adds a server or edits one. It closes once oxd has checked
// and saved it, and says why if oxd refuses.
private struct McpServerEditor: View {
    let store: Store
    let server: McpServer?
    @State private var form: McpServerForm
    // Whether this form asked oxd to save it.
    @State private var submitted = false
    @State private var removing = false
    @Environment(\.dismiss) private var dismiss

    init(store: Store, server: McpServer?) {
        self.store = store
        self.server = server
        _form = State(initialValue: McpServerForm(server))
    }

    var body: some View {
        let state = store.mcpServers
        Form {
            Section(server.map { "Edit \($0.name)" } ?? "Add Server") {
                TextField("Name", text: $form.name, prompt: Text("Letters, digits and hyphens"))
                TextField("Command", text: $form.command, prompt: Text(verbatim: "npx"))
                LabeledContent("Arguments, one per line") {
                    TextEditor(text: $form.args)
                        .font(.body)
                        .multilineTextAlignment(.leading)
                        .frame(height: 72)
                        .accessibilityLabel("Arguments, one per line")
                }
            }
            Section("Environment Variables") {
                ForEach($form.variables) { $variable in
                    HStack {
                        // A saved value is kept under this name.
                        TextField("Variable name", text: $variable.name, prompt: Text("Name"))
                            .disabled(variable.isSaved)
                        SecureField(
                            "Value of \(variable.name)", text: $variable.value,
                            prompt: Text(variable.isSaved ? "Saved" : "Value"))
                        Button("Remove \(variable.name)", systemImage: "minus.circle") {
                            form.variables.removeAll { $0.id == variable.id }
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.borderless)
                    }
                    .labelsHidden()
                }
                Button("Add Variable") { form.addVariable() }
            }
            if submitted, let refusal = state.refusal {
                Section { Text(refusal).foregroundStyle(AdaptiveColor.error).textSelection(.enabled) }
            }
        }
        .formStyle(.grouped)
        .autocorrectionDisabled()
        .frame(width: 460, height: 460)
        .toolbar {
            if let server {
                ToolbarItem(placement: .destructiveAction) {
                    Button("Remove…", role: .destructive) { removing = true }
                        .disabled(!store.link.isUp || state.changing)
                        .confirmationDialog("Remove “\(server.name)”?", isPresented: $removing) {
                            Button("Remove", role: .destructive) {
                                store.removeMcpServer(server.name)
                                dismiss()
                            }
                        } message: {
                            Text("Agents lose its tools, and Ox forgets its variables.")
                        }
                }
            }
            ToolbarItem(placement: .cancellationAction) {
                // Leaving wouldn't stop the check, which saves the server.
                Button("Cancel") { dismiss() }.disabled(submitted && state.changing)
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(submitted && state.changing ? "Checking…" : "Save") {
                    submitted = true
                    store.saveMcpServer(form.draft, replacing: server?.name)
                }
                .disabled(!store.link.isUp || state.changing || form.isBlank)
            }
        }
        .onChange(of: state.changing) {
            if submitted, !state.changing, store.mcpServers.refusal == nil { dismiss() }
        }
    }
}
#endif
