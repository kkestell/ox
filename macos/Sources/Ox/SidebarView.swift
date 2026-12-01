import OxKit
import SwiftUI

// SidebarView lists every workspace's unarchived sessions, each workspace a
// section named by its directory, with children nested beneath their parents.
struct SidebarView: View {
    let store: Store
    @State private var collapsed: Set<String> = []

    var body: some View {
        List(selection: Binding(get: { store.selection }, set: { store.select($0) })) {
            if let listing = store.listing {
                ForEach(listing.workspaces) { workspace in
                    Section((workspace.path as NSString).lastPathComponent) {
                        SessionRows(nodes: sidebarTree(listing, workspace: workspace.id), collapsed: $collapsed)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) {
            if store.listing != nil, case .down = store.link {
                Label("Reconnecting to oxd…", systemImage: "bolt.horizontal.circle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
        }
    }
}

// SessionRows lists sessions with their children beneath them, to any depth.
// A session with children is expanded unless the user collapsed it.
struct SessionRows: View {
    let nodes: [SessionNode]
    @Binding var collapsed: Set<String>

    var body: some View {
        ForEach(nodes) { node in
            if let children = node.children {
                DisclosureGroup(isExpanded: expanded(node.id)) {
                    SessionRows(nodes: children, collapsed: $collapsed)
                } label: {
                    SessionRow(session: node.session).equatable()
                }
                .tag(node.id)
            } else {
                SessionRow(session: node.session).equatable()
                    .tag(node.id)
            }
        }
    }

    private func expanded(_ id: String) -> Binding<Bool> {
        Binding(
            get: { !collapsed.contains(id) },
            set: { if $0 { collapsed.remove(id) } else { collapsed.insert(id) } }
        )
    }
}

struct SessionRow: View, Equatable {
    let session: Session

    var body: some View {
        HStack {
            Label {
                Text(session.label).lineLimit(1)
            } icon: {
                switch session.state {
                case .running:
                    ProgressView().controlSize(.small)
                case .requiresAction:
                    Image(systemName: "exclamationmark.bubble.fill").foregroundStyle(.orange)
                case .background:
                    Image(systemName: "clock")
                case .idle:
                    Image(systemName: "bubble.left.fill")
                case .parked:
                    Image(systemName: "bubble.left")
                }
            }
            if session.pinned {
                Spacer()
                Image(systemName: "pin.fill").foregroundStyle(.secondary)
            }
        }
    }
}
